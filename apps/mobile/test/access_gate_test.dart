import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/models/models.dart';
import 'package:sportora/screens/match_detail_screen.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';
import 'package:sportora/widgets/access_gate.dart';

http.Response _json(Object body, [int code = 200]) => http.Response.bytes(utf8.encode(jsonEncode(body)), code, headers: {'content-type': 'application/json; charset=utf-8'});

Map<String, dynamic> _acc(String status, {String? denied}) => {
      'status': status, 'entitled': status == 'trial_active' || status == 'subscription_active', 'planName': 'Mensuel', 'message': null,
      'startedAt': '2026-12-06T10:00:00Z', 'endsAt': '2026-12-13T10:00:00Z', 'secondsLeft': 7 * 86400, 'daysLeft': 7,
      'trial': {'offered': true, 'started': status == 'trial_active', 'days': 7, 'denied': denied == null ? null : {'reason': 'x', 'message': denied}},
    };

/// Serveur simulé : le flux n'existe qu'une fois l'essai créé côté « serveur ».
class _Server {
  bool offered = true, trialActive = false, loggedIn = false;
  String status = 'new';
  String? denyClaim;
  final calls = <String>[];
  Map<String, dynamic> streams() => trialActive
      ? {'sources': [{'id': 's1', 'protocol': 'hls', 'url': 'https://x/live.m3u8'}], 'officialLinks': [], 'locked': [], 'access': {'loggedIn': true, 'premium': true, 'gate': {'state': 'open', 'trialAvailable': false}}}
      : {'sources': [], 'officialLinks': [], 'locked': [{'id': 's1'}], 'access': {'loggedIn': loggedIn, 'premium': false, 'gate': {'state': loggedIn ? 'trial_available' : 'login_required', 'trialAvailable': offered}}};
  MockClient client() => MockClient((r) async {
        final p = r.url.path;
        calls.add('${r.method} $p');
        if (p.endsWith('/streams')) return _json(streams());
        if (p.endsWith('/trial/offer')) return _json({'offered': offered, 'days': 7});
        if (p.endsWith('/me/trial') && r.method == 'POST') {
          if (denyClaim != null) return _json(_acc(status, denied: denyClaim));
          trialActive = true; status = 'trial_active';
          return _json(_acc('trial_active'));
        }
        if (p.endsWith('/me/access')) return _json(_acc(status));
        if (p.endsWith('/details')) return _json({'state': 'unavailable', 'source': null, 'fetchedAt': null, 'data': null});
        if (p.endsWith('/plans')) return _json({'paymentsMode': 'off', 'plans': []});
        return _json([]);
      });
}

MatchItem _match(MatchStatus s, [String sport = 'football']) => MatchItem(id: 'm1', competition: 'Compétition', competitionId: null, sportSlug: sport,
    homeName: 'Equipe A', awayName: 'Equipe B', startsAt: DateTime(2026, 12, 6, 16), status: s);

void main() {
  void tall(WidgetTester t) { t.view.physicalSize = const Size(900, 2600); t.view.devicePixelRatio = 1; addTearDown(t.view.reset); }

  group('même parcours pour tous les sports', () {
    for (final sport in ['football', 'basketball', 'tennis', 'rugby', 'volleyball', 'handball', 'boxe', 'motorsport']) {
      testWidgets('$sport : match en direct fermé → fenêtre d\'accès, test gratuit en un clic, le lecteur s\'ouvre sur le match', (t) async {
        tall(t);
        final srv = _Server();
        final api = ApiClient(baseUrl: 'http://x/v1', client: srv.client());
        await t.pumpWidget(MaterialApp(theme: buildTheme(), home: MatchDetailScreen(match: _match(MatchStatus.live, sport), api: api)));
        await t.pumpAndSettle();
        expect(find.text('Regarder ce match en direct sur SPORTORA !'), findsOneWidget);
        expect(find.text('Pour accéder à la diffusion, choisissez votre accès :'), findsOneWidget);
        expect(find.text('Obtenir mon test gratuit'), findsOneWidget);
        expect(find.text('Voir les abonnements'), findsOneWidget);
        expect(srv.calls.where((c) => c.contains('/streams')).length, 1);
      });
    }
  });

  testWidgets('match pas en direct : aucune fenêtre automatique, bouton Regarder la rouvre', (t) async {
    tall(t);
    final srv = _Server();
    final api = ApiClient(baseUrl: 'http://x/v1', client: srv.client());
    await t.pumpWidget(MaterialApp(theme: buildTheme(), home: MatchDetailScreen(match: _match(MatchStatus.scheduled), api: api)));
    await t.pumpAndSettle();
    expect(find.text('Obtenir mon test gratuit'), findsNothing);
    await t.tap(find.text('Regarder'));
    await t.pumpAndSettle();
    expect(find.text('Obtenir mon test gratuit'), findsOneWidget);
  });

  testWidgets('contenu non vendable (pas de licence/pays) : aucune fenêtre, message honnête, aucun essai gâché', (t) async {
    tall(t);
    final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
      if (r.url.path.endsWith('/streams')) return _json({'sources': [], 'officialLinks': [], 'locked': [], 'access': {'loggedIn': false, 'premium': false, 'reason': 'no_license', 'gate': {'state': 'unavailable', 'trialAvailable': false}}});
      if (r.url.path.endsWith('/details')) return _json({'state': 'unavailable', 'source': null, 'fetchedAt': null, 'data': null});
      return _json([]);
    }));
    await t.pumpWidget(MaterialApp(theme: buildTheme(), home: MatchDetailScreen(match: _match(MatchStatus.live), api: api)));
    await t.pumpAndSettle();
    expect(find.text('Obtenir mon test gratuit'), findsNothing);
    expect(find.textContaining('licence de diffusion manquante'), findsOneWidget);
  });

  group('fenêtre d\'accès', () {
    Future<bool?> open(WidgetTester t, _Server srv, {bool Function()? loggedIn, GateLogin? login}) async {
      bool? result;
      final api = ApiClient(baseUrl: 'http://x/v1', client: srv.client());
      await t.pumpWidget(MaterialApp(theme: buildTheme(), home: Builder(builder: (c) => Scaffold(body: Center(child: TextButton(
          onPressed: () async => result = await showAccessGate(c, api: api, subject: 'A – B', isLoggedIn: loggedIn, login: login),
          child: const Text('ouvrir')))))));
      await t.tap(find.text('ouvrir'));
      await t.pumpAndSettle();
      return result;
    }

    testWidgets('visiteur : « Obtenir mon test gratuit » → connexion → essai créé → fenêtre fermée avec succès', (t) async {
      final srv = _Server();
      var logged = false;
      bool? result;
      final api = ApiClient(baseUrl: 'http://x/v1', client: srv.client());
      await t.pumpWidget(MaterialApp(theme: buildTheme(), home: Builder(builder: (c) => Scaffold(body: Center(child: TextButton(
          onPressed: () async => result = await showAccessGate(c, api: api, subject: 'A – B', isLoggedIn: () => logged, login: (_) async { logged = true; srv.loggedIn = true; return true; }),
          child: const Text('ouvrir')))))));
      await t.tap(find.text('ouvrir'));
      await t.pumpAndSettle();
      await t.tap(find.text('Obtenir mon test gratuit'));
      await t.pumpAndSettle();
      expect(result, isTrue);
      expect(srv.calls, contains('POST /v1/me/trial'));
      expect(srv.trialActive, isTrue);
    });

    testWidgets('visiteur qui annule la connexion : aucun essai créé', (t) async {
      final srv = _Server();
      await open(t, srv, loggedIn: () => false, login: (_) async => false);
      await t.tap(find.text('Obtenir mon test gratuit'));
      await t.pumpAndSettle();
      expect(srv.calls, isNot(contains('POST /v1/me/trial')));
      expect(find.text('Obtenir mon test gratuit'), findsOneWidget);
    });

    testWidgets('essai refusé (déjà utilisé) : message du serveur, plus de bouton d\'essai, abonnement seul', (t) async {
      final srv = _Server()..denyClaim = "L'essai gratuit a déjà été utilisé depuis cet appareil.";
      await open(t, srv, loggedIn: () => true);
      await t.tap(find.text('Obtenir mon test gratuit'));
      await t.pumpAndSettle();
      expect(find.text("L'essai gratuit a déjà été utilisé depuis cet appareil."), findsOneWidget);
      expect(find.text('Obtenir mon test gratuit'), findsNothing);
      expect(find.text('Voir les abonnements'), findsOneWidget);
    });

    testWidgets('essai terminé : « Votre essai est terminé », pas de test, bouton S\'abonner maintenant', (t) async {
      final srv = _Server()..status = 'trial_expired';
      await open(t, srv, loggedIn: () => true);
      expect(find.text('Votre essai est terminé'), findsOneWidget);
      expect(find.text('Obtenir mon test gratuit'), findsNothing);
      expect(find.text("S'abonner maintenant"), findsOneWidget);
    });

    testWidgets('accès actif mais contenu hors offre : propose les offres, jamais un nouvel essai', (t) async {
      final srv = _Server()..status = 'trial_active';
      await open(t, srv, loggedIn: () => true);
      expect(find.text("Ce contenu n'est pas dans votre offre"), findsOneWidget);
      expect(find.text('Obtenir mon test gratuit'), findsNothing);
      expect(find.text('Voir les abonnements'), findsOneWidget);
    });

    testWidgets('essai non proposé par l\'administrateur : abonnements seulement', (t) async {
      final srv = _Server()..offered = false;
      await open(t, srv, loggedIn: () => false);
      expect(find.text('Obtenir mon test gratuit'), findsNothing);
      expect(find.text('Voir les abonnements'), findsOneWidget);
    });

    testWidgets('compte suspendu : message, aucun bouton d\'achat ni d\'essai', (t) async {
      final srv = _Server()..status = 'suspended';
      await open(t, srv, loggedIn: () => true);
      expect(find.text('Compte suspendu'), findsOneWidget);
      expect(find.text('Obtenir mon test gratuit'), findsNothing);
      expect(find.text('Voir les abonnements'), findsNothing);
    });
  });
}
