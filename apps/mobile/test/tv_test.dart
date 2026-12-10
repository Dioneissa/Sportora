import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/models/models.dart';
import 'package:sportora/models/tv.dart';
import 'package:sportora/screens/channels_screen.dart';
import 'package:sportora/screens/match_detail_screen.dart';
import 'package:sportora/screens/tv_channel_screen.dart';
import 'package:sportora/screens/tv_player_screen.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/services/failover.dart';
import 'package:sportora/theme.dart';

http.Response _json(Object body, [int code = 200]) => http.Response.bytes(utf8.encode(jsonEncode(body)), code, headers: {'content-type': 'application/json; charset=utf-8'});

Map<String, Object?> _ch(String id, String name, {String access = 'available', bool live = false, bool favorite = false, String? country, List<String> languages = const [], String? category, String plan = 'free'}) =>
    {'id': id, 'kind': 'iptv', 'name': name, 'logoUrl': null, 'country': country, 'languages': languages, 'category': category, 'description': null, 'requiresPlan': plan, 'access': access, 'live': live, 'favorite': favorite, 'isDemo': false};

Map<String, Object?> _sched(String matchId, String home, String away, int hours, {String status = 'scheduled'}) => {
      'matchId': matchId, 'startsAt': DateTime.now().toUtc().add(Duration(hours: hours)).toIso8601String(), 'endsAt': null, 'status': status, 'homeScore': null, 'awayScore': null,
      'competition': {'id': 'k1', 'name': 'Ligue Test'}, 'home': {'id': 't1', 'name': home}, 'away': {'id': 't2', 'name': away},
    };

void _tall(WidgetTester t) { t.view.physicalSize = const Size(900, 2600); t.view.devicePixelRatio = 1; addTearDown(t.view.reset); }

Widget _app(Widget home) => MaterialApp(theme: buildTheme(), home: home);

void main() {
  group('bascule et reconnexion (Failover)', () {
    test('coupure en lecture : 2 reconnexions (1 s puis 3 s), puis source suivante, puis abandon', () {
      final f = Failover(2);
      expect(f.onFailure(duringPlayback: true), FailoverAction.retrySame);
      expect(f.backoff, const Duration(seconds: 1));
      expect(f.onFailure(duringPlayback: true), FailoverAction.retrySame);
      expect(f.backoff, const Duration(seconds: 3));
      expect(f.onFailure(duringPlayback: true), FailoverAction.nextSource);
      expect(f.index, 1);
      expect(f.retries, 0);
      expect(f.onFailure(duringPlayback: true), FailoverAction.retrySame);
      expect(f.onFailure(duringPlayback: true), FailoverAction.retrySame);
      expect(f.onFailure(duringPlayback: true), FailoverAction.giveUp);
    });
    test('échec à l’ouverture : source écartée tout de suite, sans attente', () {
      final f = Failover(3);
      expect(f.onFailure(duringPlayback: false), FailoverAction.nextSource);
      expect(f.onFailure(duringPlayback: false), FailoverAction.nextSource);
      expect(f.onFailure(duringPlayback: false), FailoverAction.giveUp);
    });
    test('une lecture réussie remet les tentatives à zéro', () {
      final f = Failover(1);
      f.onFailure(duringPlayback: true);
      f.onSuccess();
      expect(f.retries, 0);
    });
    test('formats : HLS partout ; DASH seulement sur Android natif ; DRM et liens externes jamais', () {
      expect(protocolSupported('hls', isWeb: true), isTrue);
      expect(protocolSupported('dash', isWeb: false, platform: TargetPlatform.android), isTrue);
      expect(protocolSupported('dash', isWeb: true, platform: TargetPlatform.android), isFalse);
      expect(protocolSupported('dash', isWeb: false, platform: TargetPlatform.iOS), isFalse);
      expect(protocolSupported('hls', drm: 'widevine', isWeb: false), isFalse); // le DRM n'est jamais contourné
      expect(protocolSupported('external_link'), isFalse);
      expect(protocolSupported('progressive', isWeb: false, platform: TargetPlatform.android), isTrue); // films et séries
      expect(protocolSupported('progressive', isWeb: true), isTrue);
      expect(protocolSupported('progressive', drm: 'widevine'), isFalse); // le DRM reste écarté
    });
  });

  group('modèles et API', () {
    test('TvChannel tolérant, accès verrouillé', () {
      final c = TvChannel.fromJson(_ch('a', 'Alpha', access: 'locked', languages: ['fr']));
      expect(c.locked, isTrue);
      expect(c.languages, ['fr']);
      expect(TvChannel.fromJson({'id': 'x', 'name': 'Stadium'}).locked, isFalse); // ancien format sans accès
    });
    test('page chaîne : heures converties en heure locale, match convertible', () {
      final p = TvChannelPage.fromJson({
        'channel': {'id': 'a', 'name': 'Alpha'}, 'access': {'state': 'available'}, 'favorite': true,
        'schedule': {'now': [], 'upcoming': [_sched('m1', 'Dakar', 'Thiès', 5)], 'past': []},
      });
      expect(p.channel.favorite, isTrue);
      expect(p.upcoming.single.startsAt.isUtc, isFalse);
      expect(p.upcoming.single.toMatchItem().homeName, 'Dakar');
    });
    test('refus de lecture : ApiException avec motif, jamais de source', () async {
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async => _json({'reason': 'territory', 'message': "Cette chaîne n'est pas disponible dans votre pays.", 'statusCode': 403}, 403)));
      await expectLater(api.tvPlay('a'), throwsA(isA<ApiException>().having((e) => e.reason, 'reason', 'territory').having((e) => e.status, 'status', 403)));
    });
    test('le signalement mobile envoie le code et jamais le message brut du moteur', () async {
      http.Request? sent;
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async { sent = r; return _json({'ok': true}); }));
      await api.tvReportError(channelId: 'c1', sourceId: 's1', code: 'playback');
      expect(sent!.url.path, '/v1/tv/playback-errors');
      expect(jsonDecode(sent!.body), {'channelId': 'c1', 'sourceId': 's1', 'code': 'playback'});
    });
    test('la requête de catalogue envoie recherche et filtres', () async {
      late Uri seen;
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async { seen = r.url; return _json([]); }));
      await api.tvChannels(q: ' alpha ', country: 'FR', language: 'fr', category: 'football', live: true, favorites: true);
      expect(seen.path, '/v1/tv/channels');
      expect(seen.queryParameters, {'q': 'alpha', 'country': 'FR', 'language': 'fr', 'category': 'football', 'live': '1', 'favorites': '1'});
    });
  });

  group('Chaînes TV', () {
    testWidgets('catalogue : verrou, direct, favoris ; recherche filtrée côté serveur', (tester) async {
      _tall(tester);
      final seen = <Uri>[];
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
        seen.add(r.url);
        if (r.url.path.endsWith('/history')) return _json([]);
        final q = r.url.queryParameters['q'];
        final all = [
          _ch('a', 'Alpha Sports', access: 'locked', live: true, country: 'FR', languages: ['fr'], category: 'football', plan: 'monthly'),
          _ch('b', 'Bêta TV', country: 'SN', languages: ['fr', 'wo'], category: 'sport'),
        ];
        return _json(q == null ? all : all.where((c) => (c['name'] as String).toLowerCase().contains(q.toLowerCase())).toList());
      }));
      await tester.pumpWidget(_app(ChannelsScreen(api: api)));
      await tester.pumpAndSettle();
      expect(find.text('Alpha Sports'), findsOneWidget);
      expect(find.text('Bêta TV'), findsOneWidget);
      expect(find.text('DIRECT'), findsOneWidget);
      expect(find.byIcon(Icons.lock_outline), findsOneWidget);       // la chaîne réservée aux abonnés est signalée
      expect(find.text('FR · Français · Football'), findsOneWidget); // pays, langue, catégorie affichés tels que fournis

      await tester.enterText(find.byType(TextField), 'alpha');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(seen.last.queryParameters['q'], 'alpha');
      expect(find.text('Bêta TV'), findsNothing);

      await tester.enterText(find.byType(TextField), 'zzz');
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpAndSettle();
      expect(find.text('Aucune chaîne ne correspond à votre recherche.'), findsOneWidget);
    });
    testWidgets('filtre pays : options tirées du catalogue, jamais d’une liste codée en dur', (tester) async {
      _tall(tester);
      final seen = <Uri>[];
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
        seen.add(r.url);
        if (r.url.path.endsWith('/history')) return _json([]);
        return _json([_ch('a', 'Alpha', country: 'FR'), _ch('b', 'Bêta', country: 'SN')]);
      }));
      await tester.pumpWidget(_app(ChannelsScreen(api: api)));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Pays'));
      await tester.pumpAndSettle();
      final sheet = find.byType(BottomSheet);
      expect(find.descendant(of: sheet, matching: find.text('FR')), findsOneWidget);
      expect(find.descendant(of: sheet, matching: find.text('SN')), findsOneWidget);
      expect(find.descendant(of: sheet, matching: find.text('US')), findsNothing);
      await tester.tap(find.descendant(of: find.byType(BottomSheet), matching: find.text('SN')));
      await tester.pumpAndSettle();
      expect(seen.last.queryParameters['country'], 'SN');
    });
    testWidgets('favori sans compte : message de connexion, état annulé', (tester) async {
      _tall(tester);
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
        if (r.url.path.endsWith('/history')) return _json([]);
        if (r.method == 'POST') return _json({'message': 'Authentification requise'}, 401);
        return _json([_ch('a', 'Alpha')]);
      }));
      await tester.pumpWidget(_app(ChannelsScreen(api: api)));
      await tester.pumpAndSettle();
      await tester.tap(find.byIcon(Icons.favorite_border));
      await tester.pumpAndSettle();
      expect(find.text('Connectez-vous pour utiliser les favoris.'), findsOneWidget);
      expect(find.byIcon(Icons.favorite_border), findsOneWidget); // pas de faux favori
    });
    testWidgets('catalogue vide : message honnête', (tester) async {
      _tall(tester);
      final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async => _json([])));
      await tester.pumpWidget(_app(ChannelsScreen(api: api)));
      await tester.pumpAndSettle();
      expect(find.textContaining('Aucune chaîne disponible'), findsOneWidget);
    });
  });

  group('Page chaîne', () {
    ApiClient api(Map<String, Object?> page) => ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async => _json(page)));
    final channel = TvChannel.fromJson(_ch('a', 'Alpha Sports'));

    testWidgets('autorisée : « Regarder en direct » et programme en cours / à venir / passé', (tester) async {
      _tall(tester);
      final a = api({
        'channel': _ch('a', 'Alpha Sports', country: 'FR', languages: ['fr'], category: 'football'), 'access': {'state': 'available'}, 'favorite': false,
        'schedule': {'now': [_sched('m1', 'Dakar', 'Thiès', -1, status: 'live')], 'upcoming': [_sched('m2', 'Saly', 'Kaolack', 5)], 'past': [_sched('m3', 'Louga', 'Matam', -48, status: 'finished')]},
      });
      await tester.pumpWidget(_app(TvChannelScreen(api: a, channel: channel)));
      await tester.pumpAndSettle();
      expect(find.text('Regarder en direct'), findsOneWidget);
      expect(find.text('EN CE MOMENT'), findsOneWidget);
      expect(find.text('PROCHAINES DIFFUSIONS'), findsOneWidget);
      expect(find.text('MATCHS PRÉCÉDENTS'), findsOneWidget);
      expect(find.text('Dakar – Thiès'), findsOneWidget);
      expect(find.text('FR · Français · Football'), findsOneWidget);
    });
    testWidgets('réservée aux abonnés : invitation à souscrire, aucun bouton de lecture ni programme', (tester) async {
      _tall(tester);
      final a = api({'channel': _ch('a', 'Alpha Sports', access: 'locked'), 'access': {'state': 'locked'}, 'favorite': false, 'schedule': {'now': [], 'upcoming': [], 'past': []}});
      await tester.pumpWidget(_app(TvChannelScreen(api: a, channel: channel)));
      await tester.pumpAndSettle();
      expect(find.text('Voir les offres'), findsOneWidget);
      expect(find.text('Regarder en direct'), findsNothing);
    });
    testWidgets('non autorisée (droits, pays) : motif clair, jamais « disponible »', (tester) async {
      _tall(tester);
      final a = api({'channel': {'id': 'a', 'name': 'Alpha Sports', 'logoUrl': null}, 'access': {'state': 'denied', 'reason': 'territory', 'message': "Cette chaîne n'est pas disponible dans votre pays (restriction de droits de diffusion)."}, 'favorite': false, 'schedule': {'now': [], 'upcoming': [], 'past': []}});
      await tester.pumpWidget(_app(TvChannelScreen(api: a, channel: channel)));
      await tester.pumpAndSettle();
      expect(find.textContaining('pas disponible dans votre pays'), findsOneWidget);
      expect(find.text('Regarder en direct'), findsNothing);
    });
    testWidgets('chaîne sans programmation : état indisponible explicite', (tester) async {
      _tall(tester);
      final a = api({'channel': _ch('a', 'Alpha Sports'), 'access': {'state': 'available'}, 'favorite': false, 'schedule': {'now': [], 'upcoming': [], 'past': []}});
      await tester.pumpWidget(_app(TvChannelScreen(api: a, channel: channel)));
      await tester.pumpAndSettle();
      expect(find.textContaining('Aucune diffusion programmée'), findsOneWidget);
    });
  });

  group('Lecture : refus affichés, aucun flux démarré', () {
    ApiClient refusing(int code, Map<String, Object?> body) => ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async => _json(body, code)));

    testWidgets('abonnement requis : message + « Voir les offres »', (tester) async {
      _tall(tester);
      final a = refusing(403, {'reason': 'plan', 'message': 'Cette chaîne est réservée aux abonnés : choisissez une offre pour la regarder.', 'loggedIn': true});
      await tester.pumpWidget(_app(TvPlayerScreen(api: a, channelId: 'a', title: 'Alpha Sports')));
      await tester.pumpAndSettle();
      expect(find.textContaining('réservée aux abonnés'), findsOneWidget);
      expect(find.text('Voir les offres'), findsOneWidget);
      expect(find.text('Réessayer'), findsNothing);
    });
    testWidgets('pays non autorisé / droits expirés : message, pas de relance inutile', (tester) async {
      _tall(tester);
      for (final (reason, msg) in [('territory', "Cette chaîne n'est pas disponible dans votre pays."), ('expired', 'Les droits de diffusion de cette chaîne ont expiré.')]) {
        await tester.pumpWidget(_app(TvPlayerScreen(key: ValueKey(reason), api: refusing(403, {'reason': reason, 'message': msg}), channelId: 'a', title: 'Alpha')));
        await tester.pumpAndSettle();
        expect(find.text(msg), findsOneWidget);
        expect(find.text('Réessayer'), findsNothing);
        expect(find.text('Voir les offres'), findsNothing);
      }
    });
    testWidgets('serveur injoignable : Réessayer proposé, l’écran reste utilisable', (tester) async {
      _tall(tester);
      final a = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async => throw Exception('réseau')));
      await tester.pumpWidget(_app(TvPlayerScreen(api: a, channelId: 'a', title: 'Alpha')));
      await tester.pumpAndSettle();
      expect(find.text('Réessayer'), findsOneWidget);
    });
  });

  group('Page match : chaînes qui le diffusent', () {
    testWidgets('liste les chaînes ; une chaîne réservée est verrouillée ; aucune chaîne = rien d’affiché', (tester) async {
      _tall(tester);
      for (final withChannels in [true, false]) {
        final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
          final p = r.url.path;
          if (p.endsWith('/channels') && p.contains('/tv/matches/')) {
            return _json(withChannels ? [
              {'channelId': 'a', 'name': 'Alpha Sports', 'logoUrl': null, 'access': 'locked', 'requiresPlan': 'monthly', 'startsAt': null},
              {'channelId': 'b', 'name': 'Bêta TV', 'logoUrl': null, 'access': 'available', 'requiresPlan': 'free', 'startsAt': null},
            ] : []);
          }
          if (p.endsWith('/streams')) return _json({'sources': [], 'officialLinks': [], 'locked': [], 'access': {'loggedIn': false, 'premium': false, 'reason': null}});
          if (p.endsWith('/details')) return _json({'state': 'unavailable', 'source': null, 'fetchedAt': null, 'data': null});
          return _json([]);
        }));
        final m = MatchItem(id: 'm1', competition: 'Ligue Test', sportSlug: 'football', homeName: 'Dakar', awayName: 'Thiès', startsAt: DateTime.now(), status: MatchStatus.scheduled);
        await tester.pumpWidget(_app(MatchDetailScreen(key: ValueKey(withChannels), match: m, api: api)));
        await tester.pumpAndSettle();
        if (withChannels) {
          expect(find.text('REGARDER SUR'), findsOneWidget);
          expect(find.text('Alpha Sports'), findsOneWidget);
          expect(find.text('Réservée aux abonnés'), findsOneWidget);
          expect(find.byIcon(Icons.lock_outline), findsWidgets);
          expect(find.byIcon(Icons.play_circle_outline), findsOneWidget);
        } else {
          expect(find.text('REGARDER SUR'), findsNothing);
        }
      }
    });
  });
}
