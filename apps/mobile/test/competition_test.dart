import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/models/models.dart';
import 'package:sportora/screens/competition_screen.dart';
import 'package:sportora/screens/match_detail_screen.dart';
import 'package:sportora/screens/scores_screen.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';

http.Response _json(Object body) => http.Response.bytes(utf8.encode(jsonEncode(body)), 200, headers: {'content-type': 'application/json; charset=utf-8'});

Map<String, Object?> _row(int rank, String name, int pts) => {
      'rank': rank, 'teamName': name, 'teamLogo': null, 'played': 13, 'won': 9, 'drawn': 3, 'lost': 1,
      'goalsFor': 20, 'goalsAgainst': 8, 'goalDiff': 12, 'points': pts, 'zone': {'label': 'Champions League', 'color': '81D6AC'},
    };

ApiClient _api({bool details = true}) => ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
      final p = r.url.path;
      if (p.endsWith('/standings')) {
        final scope = r.url.queryParameters['scope'];
        final ok = scope == 'overall';
        return _json({'state': 'ok', 'source': 'espn', 'fetchedAt': '2026-12-05T16:00:00Z', 'scope': scope, 'scopeAvailable': ok, 'season': '2026-27',
          'groups': ok ? [{'name': '', 'rows': [_row(1, 'Arsenal', 30), _row(2, 'Chelsea', 26)]}] : []});
      }
      if (p.endsWith('/teams')) return _json([{'id': 't1', 'name': 'Arsenal', 'logo_url': null}]);
      if (p.endsWith('/scorers')) return _json({'state': 'unavailable', 'source': null, 'data': null, 'reason': 'Aucune source configurée'});
      if (p.endsWith('/details')) {
        return _json(details
            ? {'state': 'ok', 'source': 'espn', 'fetchedAt': '2026-12-05T16:00:00Z', 'data': {
                'source': 'espn', 'venue': {'name': 'Emirates', 'city': 'Londres', 'attendance': 60000}, 'referee': null, 'periods': null,
                'events': [{'kind': 'goal', 'minute': "17'", 'side': 'home', 'player': 'Saka', 'related': 'Ødegaard', 'text': null}],
                'teamStats': [{'key': 'possessionPct', 'label': 'Possession (%)', 'home': '60', 'away': '40'}],
                'lineups': [], 'players': [], 'h2h': null, 'form': null,
                'coverage': {'summary': true, 'stats': true, 'lineups': false, 'players': false, 'h2h': false, 'form': false, 'venue': true, 'referee': false, 'periods': false}}}
            : {'state': 'unavailable', 'source': null, 'fetchedAt': null, 'data': null});
      }
      if (p.endsWith('/streams')) return _json({'sources': [], 'officialLinks': []});
      if (p.contains('/matches')) return _json([]);
      return _json([]);
    }));

final _m = MatchItem(id: 'm1', competition: 'Premier League', competitionId: 'c1', sportSlug: 'football', homeName: 'Arsenal', awayName: 'Chelsea',
    startsAt: DateTime(2026, 12, 5, 16), status: MatchStatus.finished, homeScore: 2, awayScore: 0);

void main() {
  testWidgets('Page championnat : classement, domicile non fourni, buteurs indisponibles', (tester) async {
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: CompetitionScreen(api: _api(), competitionId: 'c1', name: 'Premier League')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Classement'));
    await tester.pumpAndSettle();
    expect(find.text('Arsenal'), findsOneWidget);
    expect(find.text('Champions League'), findsOneWidget);
    expect(find.textContaining('Source : espn'), findsOneWidget);
    await tester.tap(find.text('Domicile'));
    await tester.pumpAndSettle();
    expect(find.textContaining("n'est pas fourni par la source"), findsOneWidget);
    expect(find.text('Arsenal'), findsNothing);
    await tester.tap(find.text('Buteurs'));
    await tester.pumpAndSettle();
    expect(find.text('Aucune source configurée'), findsOneWidget);
  });

  testWidgets('Page match : chronologie et stats fournies, compos « non fournies »', (tester) async {
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: MatchDetailScreen(match: _m, api: _api())));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Résumé'));
    await tester.pumpAndSettle();
    expect(find.text('Saka'), findsOneWidget);
    expect(find.textContaining('Emirates'), findsOneWidget);
    expect(find.textContaining('Arbitre'), findsNothing); // non fourni : rien d'inventé
    await tester.tap(find.text('Stats'));
    await tester.pumpAndSettle();
    expect(find.text('Possession (%)'), findsOneWidget);
    await tester.tap(find.text('Compos'));
    await tester.pumpAndSettle();
    expect(find.textContaining('non fournies par la source'), findsOneWidget);
  });

  testWidgets('Page match sans données : état indisponible explicite', (tester) async {
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: MatchDetailScreen(match: _m, api: _api(details: false))));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Stats'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Aucune donnée détaillée'), findsOneWidget);
  });
  testWidgets('Scores : jour courant, groupes par compétition, filtre En direct', (tester) async {
    final api = ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
      expect(r.url.path, '/v1/schedule');
      Map<String, dynamic> mk(String id, String comp, String st) => {
            'id': id, 'starts_at': '2026-12-05T15:00:00+00:00', 'status': st, 'home_score': 1, 'away_score': 0, 'stats': {},
            'competitions': {'id': comp, 'name': 'Ligue $comp', 'sports': {'slug': 'football'}},
            'home': {'id': 'h', 'name': 'Equipe $id', 'logo_url': null}, 'away': {'id': 'a', 'name': 'Rival $id', 'logo_url': null},
          };
      return _json([mk('1', 'A', 'finished'), mk('2', 'B', 'live')]);
    }));
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: ScoresScreen(api: api)));
    await tester.pumpAndSettle();
    expect(find.text('Ligue A'), findsOneWidget);
    expect(find.text('Ligue B'), findsOneWidget);
    await tester.tap(find.text('En direct').first);
    await tester.pumpAndSettle();
    expect(find.text('Ligue A'), findsNothing);
    expect(find.text('Ligue B'), findsOneWidget);
  });
}
