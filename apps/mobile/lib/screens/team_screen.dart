import 'package:flutter/material.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/data_states.dart';
import 'matches_list_screen.dart';
import 'player_screen.dart';

/// Fiche équipe : effectif (joueurs) et matchs. Toute information absente est affichée « Non disponible ».
class TeamScreen extends StatelessWidget {
  final ApiClient api;
  final String teamId, name;
  final String? logoUrl;
  const TeamScreen({super.key, required this.api, required this.teamId, required this.name, this.logoUrl});

  @override
  Widget build(BuildContext context) => DefaultTabController(
        length: 2,
        child: Scaffold(
          appBar: AppBar(
            title: Text(name),
            bottom: const TabBar(tabs: [Tab(text: 'Effectif'), Tab(text: 'Matchs')]),
          ),
          body: TabBarView(children: [
            _Squad(api: api, teamId: teamId, name: name, logoUrl: logoUrl),
            MatchesListScreen(api: api, title: name, team: teamId, embedded: true),
          ]),
        ),
      );
}

class _Squad extends StatelessWidget {
  final ApiClient api;
  final String teamId, name;
  final String? logoUrl;
  const _Squad({required this.api, required this.teamId, required this.name, this.logoUrl});

  static const _order = ['Goalkeepers', 'Defenders', 'Midfielders', 'Forwards'];
  static const _label = {'Goalkeepers': 'Gardiens', 'Defenders': 'Défenseurs', 'Midfielders': 'Milieux', 'Forwards': 'Attaquants'};

  @override
  Widget build(BuildContext context) => EnvelopeView(
        load: () => api.squad(teamId),
        unavailableText: '',
        builder: (context, env) {
          final team = (env['team'] as Map?) ?? const {};
          final venue = team['venue'] as Map?;
          final players = (env['data'] as List?)?.cast<Map>() ?? const <Map>[];
          String v(Object? x) => x == null || '$x'.isEmpty ? 'Non disponible' : '$x';
          final head = Padding(
            padding: const EdgeInsets.all(16),
            child: Row(children: [
              Crest(name: name, logoUrl: (team['logo_url'] as String?) ?? logoUrl, size: 56),
              const SizedBox(width: 16),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(name, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                Text('Stade : ${venue == null ? 'Non disponible' : v(venue['name'])}', style: const TextStyle(color: AppColors.muted)),
                Text('Fondé en : ${v(team['founded'])}', style: const TextStyle(color: AppColors.muted)),
              ])),
            ]),
          );
          if (players.isEmpty) {
            return ListView(children: [head, Unavailable('${env['reason'] ?? 'Effectif non disponible.'}')]);
          }
          final groups = <String, List<Map>>{};
          for (final p in players) { (groups[(p['position'] as String?) ?? 'Autres'] ??= []).add(p); }
          final keys = [..._order.where(groups.containsKey), ...groups.keys.where((k) => !_order.contains(k))];
          return ListView(children: [
            head,
            for (final k in keys) ...[
              Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 4), child: Text(_label[k] ?? k, style: const TextStyle(color: AppColors.muted, fontWeight: FontWeight.w700))),
              for (final p in groups[k]!)
                ListTile(
                  leading: CircleAvatar(
                    backgroundColor: AppColors.surface,
                    backgroundImage: p['photo_url'] == null ? null : NetworkImage('${p['photo_url']}'),
                    child: p['photo_url'] == null ? const Icon(Icons.person, color: AppColors.muted) : null,
                  ),
                  title: Text('${p['name']}'),
                  subtitle: Text(p['nationality'] == null ? 'Nationalité : Non disponible' : '${p['nationality']}'),
                  trailing: Text(p['shirt_number'] == null ? '' : '${p['shirt_number']}', style: display(18)),
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PlayerScreen(api: api, playerId: '${p['id']}'))),
                ),
            ],
            SourceFooter(source: env['source'] as String?, fetchedAt: env['fetchedAt'] as String?),
          ]);
        },
      );
}
