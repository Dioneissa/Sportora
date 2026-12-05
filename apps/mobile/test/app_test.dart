import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/main.dart';
import 'package:sportora/models/models.dart';
import 'package:sportora/services/api_client.dart';

const _sports = [
  {'id': 's1', 'slug': 'football', 'name': 'Football'},
  {'id': 's2', 'slug': 'basketball', 'name': 'Basketball'},
];

Map<String, dynamic> _match(String id, String status, {int? h, int? a}) => {
      'id': id,
      'starts_at': '2026-12-05T15:00:00+00:00',
      'status': status,
      'home_score': h,
      'away_score': a,
      'competitions': {'id': 'c', 'name': 'Norwegian Eliteserien', 'sports': {'slug': 'football'}},
      'home': {'id': 'h', 'name': 'Aalesund', 'logo_url': null},
      'away': {'id': 'a', 'name': 'Bodø/Glimt', 'logo_url': null},
    };

ApiClient _api(MockClientHandler handler, {String? token}) =>
    ApiClient(baseUrl: 'http://x/v1', client: MockClient(handler), token: () => token);

http.Response _json(Object body, [int code = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), code,
        headers: {'content-type': 'application/json; charset=utf-8'});

void main() {
  group('Modèles', () {
    test('MatchItem lit la réponse de l’API', () {
      final m = MatchItem.fromJson(_match('m1', 'live', h: 2, a: 1));
      expect(m.status, MatchStatus.live);
      expect([m.homeScore, m.awayScore], [2, 1]);
      expect(m.sportSlug, 'football');
      expect(m.awayName, 'Bodø/Glimt');
    });
    test('MatchItem lit horloge, détail et diffuseurs', () {
      final j = _match('m2', 'live', h: 1, a: 0)
        ..['stats'] = {'clock': "67'", 'detail': '2nd Half', 'broadcasts': ['beIN', 'ESPN+']};
      final m = MatchItem.fromJson(j);
      expect(m.clock, "67'");
      expect(m.detail, '2nd Half');
      expect(m.broadcasts, ['beIN', 'ESPN+']);
      expect(MatchItem.fromJson(_match('m3', 'scheduled')).broadcasts, isEmpty); // sans stats
    });
    test('LiveChannel et ApiClient.channels', () async {
      final api = _api((r) async {
        expect(r.url.path, '/v1/channels');
        return _json([{'id': 'c1', 'name': 'Stadium', 'country': 'US', 'logoUrl': null, 'url': 'https://x/y.m3u8'}]);
      });
      final list = await api.channels();
      expect(list.single.name, 'Stadium');
      expect(list.single.url, 'https://x/y.m3u8');
    });
    test('statut inconnu => scheduled', () => expect(parseStatus('???'), MatchStatus.scheduled));
    test('StreamInfo sépare sources et liens officiels', () {
      final i = StreamInfo.fromJson({
        'sources': [{'id': '1', 'protocol': 'hls', 'url': 'https://a/x.m3u8', 'drm': null}],
        'officialLinks': [{'id': '2', 'url': 'https://tv.example'}],
      });
      expect(i.sources.single.protocol, 'hls');
      expect(i.officialLinks, ['https://tv.example']);
    });
  });

  group('ApiClient', () {
    test('envoie le jeton et les filtres', () async {
      late http.Request seen;
      final api = _api((r) async { seen = r; return _json([_match('m1', 'live')]); }, token: 'tok');
      final list = await api.matches(sport: 'football', status: 'live');
      expect(list.length, 1);
      expect(seen.headers['Authorization'], 'Bearer tok');
      expect(seen.url.queryParameters, {'sport': 'football', 'status': 'live'});
    });
    test('401 => ApiException.unauthorized', () async {
      final api = _api((_) async => _json({'message': 'x'}, 401));
      expect(() => api.streams('m1'),
          throwsA(isA<ApiException>().having((e) => e.unauthorized, 'unauthorized', true)));
    });
    test('erreur réseau => message clair', () async {
      final api = _api((_) async => throw Exception('boom'));
      expect(() => api.sports(), throwsA(isA<ApiException>()));
    });
  });

  group('Écran d’accueil', () {
    testWidgets('affiche les sports et les matchs', (tester) async {
      final api = _api((r) async => r.url.path.endsWith('/sports')
          ? _json(_sports)
          : _json([_match('m1', 'live', h: 2, a: 1), _match('m2', 'scheduled')]));
      await tester.pumpWidget(SportoraApp(api: api));
      await tester.pumpAndSettle();
      expect(find.text('Football'), findsOneWidget);
      expect(find.text('Aalesund'), findsNWidgets(2));
      expect(find.text('EN DIRECT'), findsOneWidget);
    });
    testWidgets('liste vide et erreur réseau avec bouton Réessayer', (tester) async {
      await tester.pumpWidget(SportoraApp(api: _api((_) async => throw Exception('down'))));
      await tester.pumpAndSettle();
      expect(find.text('Impossible de joindre le serveur'), findsOneWidget);
      expect(find.text('Réessayer'), findsOneWidget);
    });
    testWidgets('aucun match', (tester) async {
      final api = _api((r) async => r.url.path.endsWith('/sports') ? _json(_sports) : _json([]));
      await tester.pumpWidget(SportoraApp(api: api));
      await tester.pumpAndSettle();
      expect(find.text('Aucun match pour le moment'), findsOneWidget);
    });
  });

  group('Design Nuit de match', () {
    testWidgets('carte en direct : minute, diffuseurs et score', (tester) async {
      final j = _match('m9', 'live', h: 2, a: 1)
        ..['stats'] = {'clock': "67'", 'broadcasts': ['beIN SPORTS', 'Sky Sports']};
      final api = _api((r) async => r.url.path.endsWith('/sports') ? _json(_sports) : _json([j]));
      await tester.pumpWidget(SportoraApp(api: api));
      await tester.pumpAndSettle();
      expect(find.text('EN DIRECT'), findsOneWidget);
      expect(find.text(" · 67'"), findsOneWidget);
      expect(find.text('2 – 1'), findsOneWidget);
      expect(find.text('beIN SPORTS · Sky Sports'), findsOneWidget);
    });
    testWidgets('navigation : Chaînes puis Profil', (tester) async {
      final api = _api((r) async {
        if (r.url.path.endsWith('/channels')) {
          return _json([{'id': 'c1', 'name': 'Stadium', 'country': 'US', 'logoUrl': null, 'url': 'https://x/y.m3u8'}]);
        }
        return r.url.path.endsWith('/sports') ? _json(_sports) : _json([]);
      });
      await tester.pumpWidget(SportoraApp(api: api));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Chaînes'));
      await tester.pumpAndSettle();
      expect(find.text('Stadium'), findsOneWidget);
      await tester.tap(find.text('Profil'));
      await tester.pumpAndSettle();
      expect(find.text('Invité'), findsOneWidget);
    });
  });

  group('Explorer et Favoris', () {
    final sent = <String>[];
    Future<http.Response> handler(http.Request r) async {
      final path = r.url.path;
      if (path.endsWith('/sports')) return _json(_sports);
      if (path.endsWith('/competitions/popular')) {
        return _json([{'id': 'c1', 'name': 'English Premier League', 'sport': 'Football', 'matches': 9, 'live': 4}]);
      }
      if (path.endsWith('/search')) {
        return _json({'teams': [{'id': 't1', 'name': 'Liverpool', 'logoUrl': null, 'sport': 'Football'}], 'competitions': []});
      }
      if (path.endsWith('/me/favorites/details')) {
        return _json({
          'teams': [{'id': 't1', 'name': 'Liverpool', 'logoUrl': null,
            'next': {'matchId': 'm1', 'startsAt': '2026-12-06T20:45:00+00:00', 'status': 'scheduled', 'opponent': 'Chelsea'}}],
          'competitions': [{'id': 'c1', 'name': 'English Premier League'}],
          'sports': [],
        });
      }
      if (path.endsWith('/me/favorites') && r.method == 'GET') return _json([]);
      if (path.contains('/me/favorites')) { sent.add('${r.method} ${r.body}'); return _json({'ok': true}); }
      if (r.url.queryParameters['status'] == 'live') return _json([_match('m1', 'live', h: 1, a: 0)]);
      return _json([]);
    }

    testWidgets('Explorer : sports avec direct, compétitions actives, recherche et suivi', (tester) async {
      sent.clear();
      await tester.pumpWidget(SportoraApp(api: _api(handler, token: 'tok')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Explorer'));
      await tester.pumpAndSettle();
      expect(find.text('● 1 en direct'), findsOneWidget); // football : 1 match en direct
      expect(find.text('English Premier League'), findsOneWidget);
      expect(find.text('● 4 en direct'), findsOneWidget);

      await tester.enterText(find.byType(TextField), 'liver');
      await tester.pump(const Duration(milliseconds: 500));
      await tester.pumpAndSettle();
      expect(find.text('Liverpool'), findsOneWidget);
      final heart = find.descendant(of: find.byType(ListTile), matching: find.byIcon(Icons.favorite_border));
      await tester.tap(heart);
      await tester.pumpAndSettle();
      expect(sent, ['PUT {"kind":"team","refId":"t1"}']);
      expect(find.descendant(of: find.byType(ListTile), matching: find.byIcon(Icons.favorite)), findsOneWidget);
    });

    testWidgets('Favoris : équipe suivie avec son prochain match', (tester) async {
      await tester.pumpWidget(SportoraApp(api: _api(handler, token: 'tok')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Favoris'));
      await tester.pumpAndSettle();
      expect(find.text('Liverpool'), findsOneWidget);
      expect(find.textContaining('contre Chelsea'), findsOneWidget);
      expect(find.text('English Premier League'), findsOneWidget);
    });

    testWidgets('Favoris sans connexion : invite à se connecter', (tester) async {
      final api = _api((r) async => r.url.path.endsWith('/me/favorites/details')
          ? _json({'message': 'x'}, 401)
          : r.url.path.endsWith('/sports') ? _json(_sports) : _json([]));
      await tester.pumpWidget(SportoraApp(api: api));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Favoris'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Connectez-vous pour retrouver'), findsOneWidget);
      expect(find.text('Se connecter'), findsOneWidget);
    });
  });
}
