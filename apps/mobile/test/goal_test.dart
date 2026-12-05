import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/screens/competition_screen.dart';
import 'package:sportora/screens/team_screen.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';

http.Response _json(Object body) => http.Response.bytes(utf8.encode(jsonEncode(body)), 200, headers: {'content-type': 'application/json; charset=utf-8'});

ApiClient _api({bool squad = true}) => ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
      final p = r.url.path;
      if (p.endsWith('/scorers')) {
        return _json({'state': 'ok', 'source': 'goal', 'fetchedAt': '2026-12-05T16:00:00Z', 'data': [
          {'rank': 1, 'player': 'Erling Haaland', 'team': 'Manchester City', 'goals': 12, 'assists': 3, 'penalties': 2},
          {'rank': 2, 'player': 'Alexander Isak', 'team': 'Liverpool', 'goals': 7, 'assists': null, 'penalties': null},
        ]});
      }
      if (p.endsWith('/squad')) {
        return _json(squad
            ? {'state': 'ok', 'source': 'goal', 'fetchedAt': '2026-12-05T16:00:00Z', 'team': {'id': 't1', 'name': 'US Gorée', 'logo_url': null, 'venue': null, 'founded': 1933},
               'data': [
                 {'id': 'p1', 'name': "M. N'Geye", 'position': 'Forwards', 'photo_url': null, 'nationality': null, 'shirt_number': null, 'stats': {}},
                 {'id': 'p2', 'name': 'A. Diop', 'position': 'Goalkeepers', 'photo_url': null, 'nationality': 'Sénégal', 'shirt_number': '1', 'stats': {}},
               ]}
            : {'state': 'unavailable', 'source': null, 'data': null, 'reason': 'Effectif non disponible pour cette équipe.', 'team': {'id': 't1', 'name': 'US Gorée', 'venue': null, 'founded': null}});
      }
      if (p.endsWith('/teams')) return _json([{'id': 't1', 'name': 'US Gorée', 'logo_url': null}]);
      return _json([]);
    }));

void main() {
  testWidgets('Buteurs : buts, passes et penaltys ; valeurs absentes = tiret, jamais 0', (tester) async {
    tester.view.physicalSize = const Size(900, 1600); tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: CompetitionScreen(api: _api(), competitionId: 'c1', name: 'Premier League')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Buteurs'));
    await tester.pumpAndSettle();
    expect(find.text('Erling Haaland'), findsOneWidget);
    expect(find.text('Passes'), findsOneWidget);
    expect(find.text('12'), findsOneWidget);
    expect(find.text('—'), findsNWidgets(2)); // Isak : passes et penaltys non fournis
    expect(find.textContaining('Source : goal'), findsOneWidget);
  });

  testWidgets('Équipe : effectif par poste, champs manquants « Non disponible »', (tester) async {
    tester.view.physicalSize = const Size(900, 1600); tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: TeamScreen(api: _api(), teamId: 't1', name: 'US Gorée')));
    await tester.pumpAndSettle();
    expect(find.text('Gardiens'), findsOneWidget);
    expect(find.text('Attaquants'), findsOneWidget);
    expect(find.text('Stade : Non disponible'), findsOneWidget);
    expect(find.text('Fondé en : 1933'), findsOneWidget);
    expect(find.text('Nationalité : Non disponible'), findsOneWidget);
  });

  testWidgets('Équipe sans effectif : message explicite', (tester) async {
    tester.view.physicalSize = const Size(900, 1600); tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(theme: buildTheme(), home: TeamScreen(api: _api(squad: false), teamId: 't1', name: 'US Gorée')));
    await tester.pumpAndSettle();
    expect(find.text('Effectif non disponible pour cette équipe.'), findsOneWidget);
    expect(find.text('Fondé en : Non disponible'), findsOneWidget);
  });
}
