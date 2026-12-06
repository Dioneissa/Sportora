import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/device_session.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';
import 'package:sportora/widgets/iptv_offers.dart';

http.Response _json(Object body, [int code = 200]) => http.Response.bytes(utf8.encode(jsonEncode(body)), code, headers: {'content-type': 'application/json; charset=utf-8'});

Map<String, dynamic> _access(String status) => {
      'status': status, 'entitled': status == 'trial_active' || status == 'subscription_active', 'kind': status == 'trial_active' ? 'trial' : 'monthly', 'message': 'm',
      'activationCode': 'K7M2-9QXP', 'secondsLeft': 86400, 'connection': {'kind': 'xtream', 'name': 'Source'}, 'trial': {'offered': status == 'new', 'days': 2},
    };

/// Faux serveur : l'accès n'existe qu'après le test créé ou le paiement confirmé côté « serveur ».
class _Srv {
  String status = 'new', mode = 'simulated';
  String? trialState; // forcé par un test ; sinon déduit de l'état de l'appareil
  final calls = <String>[];
  MockClient client() => MockClient((r) async {
        final p = r.url.path; calls.add('${r.method} $p');
        if (p.endsWith('/device/offers')) {
          return _json({'paymentsMode': mode, 'trial': {'offered': (trialState ?? (status == 'new' ? 'available' : 'active')) == 'available', 'days': 2, 'state': trialState ?? (status == 'new' ? 'available' : 'active')}, 'offers': [
            {'code': 'mensuel', 'name': 'Mensuel', 'description': null, 'durationDays': 30, 'priceCents': 500000, 'currency': 'XOF', 'maxDevices': 1, 'features': ['Direct', 'Films']},
          ]});
        }
        if (p.endsWith('/device/trial')) { status = 'trial_active'; return _json(_access(status)); }
        if (p.endsWith('/device/checkout')) return _json({'paymentId': 'p1', 'provider': 'simulated', 'test': true, 'offer': 'Mensuel', 'amountCents': 500000, 'currency': 'XOF'});
        if (p.contains('/simulate')) {
          final ok = jsonDecode(r.body)['outcome'] == 'success';
          if (ok) status = 'subscription_active';
          return _json({'status': ok ? 'paid' : 'failed', 'activated': ok, 'access': _access(status)});
        }
        if (p.endsWith('/device/sync')) return _json(_access(status));
        return _json({});
      });
}

/// Les indicateurs d'attente animent sans fin : on avance le temps par petits pas au lieu d'attendre un écran « calme ».
extension on WidgetTester { Future<void> flush() async { for (var i = 0; i < 8; i++) { await pump(const Duration(milliseconds: 100)); } } }

void main() {
  tearDown(() => DeviceSession.current = null);

  Future<(_Srv, DeviceSession, List<int>)> mountWith(WidgetTester t, void Function(_Srv) cfg) async {
    t.view.physicalSize = const Size(900, 2200); t.view.devicePixelRatio = 1; addTearDown(t.view.reset);
    final srv = _Srv(); cfg(srv);
    final api = ApiClient(baseUrl: 'http://x/v1', client: srv.client(), deviceId: 'device-test-0001')..deviceSecret = 'secret';
    final session = DeviceSession(api);
    final done = <int>[];
    await t.pumpWidget(MaterialApp(theme: buildTheme(), home: Scaffold(body: SingleChildScrollView(child: IptvOffersPanel(api: api, session: session, onActivated: () => done.add(1))))));
    await t.pumpAndSettle();
    return (srv, session, done);
  }

  Future<(_Srv, DeviceSession, List<int>)> mount(WidgetTester t, {String mode = 'simulated'}) => mountWith(t, (s) => s.mode = mode);

  testWidgets('test gratuit : un clic crée le test côté serveur et ouvre l’accès sans administrateur', (t) async {
    final (srv, session, done) = await mount(t);
    expect(find.textContaining('OBTENIR MON TEST GRATUIT'), findsOneWidget);
    expect(find.text('Mensuel'), findsOneWidget);
    expect(find.textContaining('5 000 XOF'), findsOneWidget);          // prix lu depuis le serveur
    await t.tap(find.byKey(const ValueKey('iptv-trial')));
    await t.flush();
    expect(srv.calls, contains('POST /v1/device/trial'));
    expect(done.length, 1);
    expect(session.access!.entitled, isTrue);
    expect(session.access!.status, 'trial_active');
  });

  testWidgets('essai déjà utilisé : pas de bouton, message exact, abonnements affichés', (t) async {
    final (srv, _, _) = await mountWith(t, (s) => s.trialState = 'used');
    expect(find.byKey(const ValueKey('iptv-trial')), findsNothing);
    expect(find.text("Votre période d'essai a déjà été utilisée. Choisissez un abonnement pour continuer."), findsOneWidget);
    expect(find.text('Mensuel'), findsOneWidget);
    expect(srv.calls, isNot(contains('POST /v1/device/trial')));
  });

  testWidgets('aucune offre d’essai configurée : message explicite au lieu d’un bouton inutile', (t) async {
    await mountWith(t, (s) => s.trialState = 'not_configured');
    expect(find.byKey(const ValueKey('iptv-trial')), findsNothing);
    expect(find.textContaining("aucune offre d'essai n'est configurée"), findsOneWidget);
  });


  testWidgets('abonnement : choix de l’offre → paiement confirmé → accès ouvert', (t) async {
    final (srv, session, done) = await mount(t);
    await t.tap(find.byKey(const ValueKey('buy-mensuel')));
    await t.flush();
    expect(find.text('Paiement de test'), findsOneWidget);
    expect(done, isEmpty);                                              // rien d'ouvert avant la confirmation
    await t.tap(find.byKey(const ValueKey('pay-confirm')));
    await t.flush();
    expect(srv.calls, containsAllInOrder(['POST /v1/device/checkout', 'POST /v1/device/payments/p1/simulate']));
    expect(done.length, 1);
    expect(session.access!.status, 'subscription_active');
  });

  testWidgets('paiement échoué : message clair, aucun accès', (t) async {
    final (_, session, done) = await mount(t);
    await t.tap(find.byKey(const ValueKey('buy-mensuel')));
    await t.flush();
    await t.tap(find.text('Échec du paiement'));
    await t.flush();
    expect(find.textContaining('paiement a échoué'), findsOneWidget);
    expect(done, isEmpty);
    expect(session.access?.entitled ?? false, isFalse);
  });

  testWidgets('paiement non configuré côté serveur : pas de bouton d’achat, jamais d’accès simulé', (t) async {
    final (_, _, done) = await mount(t, mode: 'off');
    expect(find.byKey(const ValueKey('buy-mensuel')), findsNothing);
    expect(find.textContaining('bientôt disponible'), findsOneWidget);
    expect(done, isEmpty);
  });
}
