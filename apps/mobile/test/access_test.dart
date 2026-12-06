import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/models/access.dart';
import 'package:sportora/screens/profile_screen.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';
import 'package:sportora/widgets/access_banner.dart';

http.Response _json(Object body, [int code = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), code, headers: {'content-type': 'application/json; charset=utf-8'});

Map<String, dynamic> _acc(String status, {int? secondsLeft, String? message, String? plan, bool offered = true}) => {
      'status': status, 'entitled': status == 'trial_active' || status == 'subscription_active', 'planName': plan, 'message': message,
      'startedAt': '2026-12-01T10:00:00Z', 'endsAt': '2026-12-08T10:00:00Z', 'secondsLeft': secondsLeft,
      'daysLeft': secondsLeft == null ? null : (secondsLeft / 86400).ceil(), 'serverTime': '2026-12-05T10:00:00Z',
      'trial': {'offered': offered, 'started': true, 'days': 7, 'denied': null},
    };

Widget _host(Widget child) => MaterialApp(theme: buildTheme(), home: Scaffold(body: Center(child: child)));

void main() {
  group('AccessInfo', () {
    test('lit le statut et les dates du serveur', () {
      final a = AccessInfo.fromJson(_acc('trial_active', secondsLeft: 3 * 86400, plan: 'Mensuel'));
      expect(a.isTrial, isTrue);
      expect(a.entitled, isTrue);
      expect(a.remainingText, '3 jours restants');
      expect(a.endsAt, isNotNull);
    });
    test('moins d\'un jour, un jour, expiré', () {
      expect(AccessInfo.fromJson(_acc('trial_active', secondsLeft: 3600)).remainingText, "moins d'un jour restant");
      expect(AccessInfo.fromJson(_acc('trial_active', secondsLeft: 86400)).remainingText, '1 jour restant');
      expect(AccessInfo.fromJson(_acc('trial_expired', secondsLeft: 0)).remainingText, isNull);
    });
    test('date absente = « Non disponible »', () => expect(AccessInfo.formatDate(null), 'Non disponible'));
  });

  group('AccessBanner', () {
    testWidgets('essai actif : jours restants', (t) async {
      await t.pumpWidget(_host(AccessBanner(access: AccessInfo.fromJson(_acc('trial_active', secondsLeft: 4 * 86400)), onSubscribe: () {})));
      expect(find.text('Essai gratuit : 4 jours restants'), findsOneWidget);
    });
    testWidgets('essai terminé : message et bouton S\'abonner maintenant', (t) async {
      var taps = 0;
      await t.pumpWidget(_host(AccessBanner(access: AccessInfo.fromJson(_acc('trial_expired')), onSubscribe: () => taps++)));
      expect(find.text('Votre essai est terminé'), findsOneWidget);
      await t.tap(find.text("S'abonner maintenant"));
      expect(taps, 1);
    });
    testWidgets('abonnement actif, nouveau compte, visiteur : aucun bandeau', (t) async {
      for (final a in [AccessInfo.fromJson(_acc('subscription_active', secondsLeft: 86400 * 20)), AccessInfo.fromJson(_acc('new')), null]) {
        await t.pumpWidget(_host(AccessBanner(access: a, onSubscribe: () {})));
        expect(find.byType(Material).evaluate().where((e) => e.widget.key != null).isEmpty, isTrue);
        expect(find.textContaining('essai'), findsNothing);
      }
    });
    testWidgets('suspendu : message du serveur, sans bouton', (t) async {
      await t.pumpWidget(_host(AccessBanner(access: AccessInfo.fromJson(_acc('suspended', message: 'Compte suspendu.')), onSubscribe: () {})));
      expect(find.text('Compte suspendu.'), findsOneWidget);
      expect(find.text("S'abonner maintenant"), findsNothing);
    });
  });

  group('AccessCard', () {
    testWidgets('essai expiré : dates, bouton, données conservées', (t) async {
      await t.pumpWidget(_host(AccessCard(access: AccessInfo.fromJson(_acc('trial_expired', message: "Votre période d'essai est terminée.")), onSubscribe: () {})));
      expect(find.text('Essai terminé'), findsOneWidget);
      expect(find.textContaining('Début : '), findsOneWidget);
      expect(find.textContaining('Terminé le : '), findsOneWidget);
      expect(find.text("S'abonner maintenant"), findsOneWidget);
      expect(find.textContaining('favoris'), findsOneWidget);
    });
    testWidgets('abonnement actif : offre et fin, pas de bouton', (t) async {
      await t.pumpWidget(_host(AccessCard(access: AccessInfo.fromJson(_acc('subscription_active', secondsLeft: 86400 * 20, plan: 'Mensuel')), onSubscribe: () {})));
      expect(find.text('Abonnement actif'), findsOneWidget);
      expect(find.text('Offre : Mensuel'), findsOneWidget);
      expect(find.textContaining('Fin : '), findsOneWidget);
      expect(find.text("S'abonner maintenant"), findsNothing);
    });
  });

  group('ApiClient.access', () {
    test('invité ou serveur injoignable → null (rien d\'inventé)', () async {
      final unauth = ApiClient(baseUrl: 'http://x/v1', client: MockClient((_) async => _json({'message': 'x'}, 401)));
      expect(await unauth.access(), isNull);
      final down = ApiClient(baseUrl: 'http://x/v1', client: MockClient((_) async => throw Exception('net')));
      expect(await down.access(), isNull);
    });
    test('envoie l\'identifiant d\'appareil et lit la réponse', () async {
      String? device;
      final api = ApiClient(baseUrl: 'http://x/v1', deviceId: 'dev-1', token: () => 'tok', client: MockClient((r) async {
        device = r.headers['X-Device-Id'];
        expect(r.url.path, '/v1/me/access');
        return _json(_acc('trial_active', secondsLeft: 86400 * 2));
      }));
      final a = await api.access();
      expect(device, 'dev-1');
      expect(a!.isTrial, isTrue);
    });
  });

  testWidgets('Profil : la carte « Mon accès » n\'apparaît pas sans compte connecté', (t) async {
    final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((_) async => _json(_acc('trial_active', secondsLeft: 86400))));
    await t.pumpWidget(MaterialApp(theme: buildTheme(), home: ProfileScreen(api: api)));
    await t.pumpAndSettle();
    expect(find.byKey(const ValueKey('access-card')), findsNothing);
  });
}
