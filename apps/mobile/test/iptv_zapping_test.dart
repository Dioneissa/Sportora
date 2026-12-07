import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/models/player.dart';
import 'package:sportora/models/tv.dart';
import 'package:sportora/screens/iptv_screen.dart';
import 'package:sportora/services/api_client.dart';

http.Response _json(Object body, [int code = 200]) =>
    http.Response.bytes(utf8.encode(jsonEncode(body)), code, headers: {'content-type': 'application/json; charset=utf-8'});

void main() {
  final requested = <String>[];
  ApiClient api() => ApiClient(baseUrl: 'http://x/v1', client: MockClient((r) async {
        if (r.url.path.endsWith('/player/play')) {
          final id = (jsonDecode(r.body) as Map)['id'] as String;
          requested.add(id);
          return _json({'playUrl': 'http://sportora.test/$id.m3u8', 'protocol': 'hls', 'headers': {'User-Agent': 'UA-$id'}});
        }
        if (r.url.path.contains('/player/epg/')) return _json({'available': false, 'programs': []});
        return _json({'message': 'inattendu'}, 404);
      }), token: () => null);

  const channels = [PlayerItem(id: '1', name: 'Chaîne A'), PlayerItem(id: '2', name: 'Chaîne B'), PlayerItem(id: '3', name: 'Chaîne C')];

  // Faux lecteur : affiche l'adresse que le chargeur de sources renvoie (le moteur vidéo natif n'existe pas dans un test).
  Widget screen({String type = 'live', List<PlayerItem> list = channels, int index = 1}) => MaterialApp(
        home: IptvPlayerScreen(
          api: api(), type: type, id: list.isEmpty ? '9' : list[index].id, title: 'Titre initial', epg: type == 'live', channels: list, index: index,
          playerBuilder: (context, load, next, previous) => FutureBuilder<List<PlayableSource>>(
            future: load(),
            builder: (_, s) => Column(children: [
              Text(s.hasData ? 'lit ${s.data!.first.url} ua=${s.data!.first.headers['User-Agent']}' : 'chargement'),
              Text('next=${next != null} previous=${previous != null}'),
              TextButton(onPressed: next, child: const Text('touche-suivante')),
            ]),
          ),
        ),
      );

  setUp(requested.clear);

  testWidgets('zapping : suivante / précédente changent de chaîne, de titre et de flux ; les bornes sont désactivées', (t) async {
    await t.pumpWidget(screen());
    await t.pumpAndSettle();
    expect(find.text('Chaîne B'), findsOneWidget);
    expect(find.text('lit http://sportora.test/2.m3u8 ua=UA-2'), findsOneWidget);
    expect(find.text('next=true previous=true'), findsOneWidget);

    await t.tap(find.byTooltip('Chaîne suivante'));
    await t.pumpAndSettle();
    expect(find.text('Chaîne C'), findsOneWidget);
    expect(find.text('lit http://sportora.test/3.m3u8 ua=UA-3'), findsOneWidget);
    expect(find.text('next=false previous=true'), findsOneWidget);           // dernière chaîne : plus de suivante
    expect(t.widget<IconButton>(find.widgetWithIcon(IconButton, Icons.skip_next)).onPressed, isNull);

    await t.tap(find.byTooltip('Chaîne précédente'));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Chaîne précédente'));
    await t.pumpAndSettle();
    expect(find.text('Chaîne A'), findsOneWidget);
    expect(find.text('next=true previous=false'), findsOneWidget);           // première chaîne : plus de précédente
    expect(t.widget<IconButton>(find.widgetWithIcon(IconButton, Icons.skip_previous)).onPressed, isNull);
    expect(requested.last, '1');
  });

  testWidgets('la touche « suivante » du lecteur (télécommande) passe à la chaîne suivante', (t) async {
    await t.pumpWidget(screen(index: 0));
    await t.pumpAndSettle();
    await t.tap(find.text('touche-suivante'));
    await t.pumpAndSettle();
    expect(find.text('Chaîne B'), findsOneWidget);
    expect(requested.last, '2');
  });

  testWidgets('un film ou une liste d\'une seule chaîne : aucun zapping proposé', (t) async {
    await t.pumpWidget(screen(type: 'movie'));
    await t.pumpAndSettle();
    expect(find.byTooltip('Chaîne suivante'), findsNothing);
    expect(find.text('next=false previous=false'), findsOneWidget);
    await t.pumpWidget(screen(list: const [PlayerItem(id: '5', name: 'Seule')], index: 0));
    await t.pumpAndSettle();
    expect(find.byTooltip('Chaîne suivante'), findsNothing);
  });

  testWidgets('programme TV : « En cours » seulement si début et fin sont connus', (t) async {
    final now = DateTime.now();
    final mock = ApiClient(baseUrl: 'http://x/v1', token: () => null, client: MockClient((r) async {
      if (r.url.path.contains('/player/epg/')) {
        return _json({'available': true, 'programs': [
          {'title': 'Journal', 'start': now.subtract(const Duration(minutes: 10)).toUtc().toIso8601String(), 'end': now.add(const Duration(minutes: 20)).toUtc().toIso8601String()},
          {'title': 'Film', 'start': now.add(const Duration(minutes: 20)).toUtc().toIso8601String(), 'end': now.add(const Duration(minutes: 80)).toUtc().toIso8601String()},
          {'title': 'Sans heures'},
        ]});
      }
      return _json({'playUrl': 'http://sportora.test/1.m3u8', 'protocol': 'hls'});
    }));
    await t.pumpWidget(MaterialApp(home: IptvPlayerScreen(api: mock, type: 'live', id: '1', title: 'T', epg: true, playerBuilder: (c, l, n, p) => const SizedBox.shrink())));
    await t.pumpAndSettle();
    expect(find.textContaining('En cours · '), findsOneWidget);     // seulement « Journal »
    expect(find.text('Journal'), findsOneWidget); expect(find.text('Film'), findsOneWidget); expect(find.text('Sans heures'), findsOneWidget);
  });
}
