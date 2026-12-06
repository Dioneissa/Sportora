import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/models/models.dart';
import 'package:sportora/screens/match_detail_screen.dart';
import 'package:sportora/screens/premium_screen.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';

http.Response _json(Object body, [int code = 200]) => http.Response.bytes(utf8.encode(jsonEncode(body)), code, headers: {'content-type': 'application/json; charset=utf-8'});

const _plan = {'code': 'monthly', 'name': 'Mensuel', 'interval': 'monthly', 'price_cents': 250000, 'currency': 'XOF', 'duration_days': 30, 'max_devices': 2, 'description': '30 jours', 'features': []};

/// API simulée : l'abonnement n'existe qu'après confirmation du « backend » (simulate success).
class _Fake {
  bool premium = false;
  final calls = <String>[];
  MockClient client({String mode = 'simulated', List plans = const [_plan]}) => MockClient((r) async {
        calls.add('${r.method} ${r.url.path}');
        final p = r.url.path;
        if (p.endsWith('/plans')) return _json({'paymentsMode': mode, 'plans': plans});
        if (p.endsWith('/streams')) {
          return _json(premium
              ? {'sources': [{'id': 's2', 'protocol': 'hls', 'url': 'https://x/p.m3u8'}], 'officialLinks': [], 'locked': [], 'access': {'loggedIn': true, 'premium': true, 'reason': null}}
              : {'sources': [], 'officialLinks': [], 'locked': [{'id': 's2'}], 'access': {'loggedIn': false, 'premium': false, 'reason': null}});
        }
        if (p.endsWith('/details')) return _json({'state': 'unavailable', 'source': null, 'fetchedAt': null, 'data': null});
        if (p.endsWith('/checkout')) return _json({'paymentId': 'pay1', 'amountCents': 250000}, 201);
        if (p.endsWith('/simulate')) {
          final ok = jsonDecode(r.body)['outcome'] == 'success';
          if (ok) premium = true;
          return _json({'status': ok ? 'paid' : 'failed', 'premiumActive': ok}, 201);
        }
        if (p.contains('/me/payments/')) return _json({'status': 'paid', 'premiumActive': premium});
        return _json([]);
      });
}

final _m = MatchItem(id: 'm1', competition: 'Premier League', competitionId: null, sportSlug: 'football', homeName: 'Arsenal', awayName: 'Chelsea',
    startsAt: DateTime(2026, 12, 5, 16), status: MatchStatus.scheduled);

void main() {
  void tall(WidgetTester t) { t.view.physicalSize = const Size(900, 2600); t.view.devicePixelRatio = 1; addTearDown(t.view.reset); }
  testWidgets('Visiteur : match Premium → présentation Premium avec tarifs et 3 actions, sans compte demandé avant', (tester) async {
    tall(tester);
    final fake = _Fake();
    final api = ApiClient(baseUrl: 'http://x/v1', client: fake.client());
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: MatchDetailScreen(match: _m, api: api)));
    await tester.pumpAndSettle();
    expect(find.textContaining('réservé aux abonnés Premium'), findsOneWidget);
    expect(find.text('Se connecter'), findsNothing); // aucune demande de compte tant qu'on ne clique pas
    await tester.tap(find.text('Regarder'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Voir les abonnements')); // la fenêtre d'accès propose les offres
    await tester.pumpAndSettle();
    expect(find.text('Sportora Premium'), findsOneWidget);
    expect(find.text('2500 XOF'), findsOneWidget);
    expect(find.text('Devenir Premium'), findsOneWidget);
    expect(find.text('Créer un compte'), findsOneWidget);
    expect(find.text('Se connecter'), findsOneWidget);
  });

  testWidgets('Parcours : créer un compte → payer (test) → activation confirmée par le backend → retour au match', (tester) async {
    tall(tester);
    final fake = _Fake();
    final api = ApiClient(baseUrl: 'http://x/v1', client: fake.client());
    var logged = false;
    var loginCalls = 0;
    bool? result;
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: Builder(builder: (c) => Scaffold(body: Center(child: TextButton(
        onPressed: () async => result = await Navigator.of(c).push<bool>(MaterialPageRoute(builder: (_) => PremiumScreen(
            api: api, isLoggedIn: () => logged, login: (ctx, {required signUp}) async { loginCalls++; logged = true; return true; }))),
        child: const Text('ouvrir')))))));
    await tester.tap(find.text('ouvrir'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Devenir Premium')); // visiteur : on lui demande un compte à ce moment seulement
    await tester.pumpAndSettle();
    expect(loginCalls, 1);
    expect(find.text('Paiement'), findsOneWidget);
    expect(find.textContaining('Mode TEST'), findsOneWidget);
    expect(fake.premium, false);
    await tester.tap(find.text('Payer (simulation)'));
    await tester.pumpAndSettle();
    expect(fake.premium, true);
    expect(result, true);
    expect(fake.calls.where((c) => c.contains('/me/payments/pay1')).isNotEmpty, true); // relecture de l'état backend
  });

  testWidgets('Paiement refusé : aucun abonnement, message clair', (tester) async {
    tall(tester);
    final fake = _Fake();
    final api = ApiClient(baseUrl: 'http://x/v1', client: fake.client());
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: PremiumScreen(api: api, isLoggedIn: () => true)));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Devenir Premium'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Simuler un paiement refusé'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Paiement refusé'), findsOneWidget);
    expect(fake.premium, false);
  });

  testWidgets('Paiement non activé ou aucune offre tarifée : bouton désactivé / message, pas de faux tarif', (tester) async {
    tall(tester);
    final api = ApiClient(baseUrl: 'http://x/v1', client: _Fake().client(plans: const []));
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: PremiumScreen(api: api, isLoggedIn: () => false)));
    await tester.pumpAndSettle();
    expect(find.textContaining('tarifs Premium seront affichés prochainement'), findsOneWidget);
    final api2 = ApiClient(baseUrl: 'http://x/v1', client: _Fake().client(mode: 'off'));
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: PremiumScreen(key: UniqueKey(), api: api2, isLoggedIn: () => false)));
    await tester.pumpAndSettle();
    expect(find.textContaining('pas encore activé'), findsOneWidget);
    expect(tester.widget<FilledButton>(find.widgetWithText(FilledButton, 'Devenir Premium')).onPressed, isNull);
  });

  test('ApiClient : message métier du backend (limite d\'appareils) et en-tête d\'appareil', () async {
    String? sentDevice;
    final api = ApiClient(baseUrl: 'http://x/v1', deviceId: 'dev-123456789', client: MockClient((r) async {
      sentDevice = r.headers['X-Device-Id'] ?? r.headers['x-device-id'];
      return _json({'code': 'device_limit', 'message': 'Limite de 2 appareils atteinte.'}, 403);
    }));
    await expectLater(api.streams('m1'), throwsA(isA<ApiException>().having((e) => e.message, 'message', contains('Limite de 2 appareils'))));
    expect(sentDevice, 'dev-123456789');
  });
}
