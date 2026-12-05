import 'package:flutter/material.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/data_states.dart';
import '../widgets/standings_view.dart';
import 'matches_list_screen.dart';
import 'team_screen.dart';

/// Page d'un championnat : matchs, classement, équipes, buteurs.
class CompetitionScreen extends StatelessWidget {
  final ApiClient api;
  final String competitionId, name;
  const CompetitionScreen({super.key, required this.api, required this.competitionId, required this.name});

  @override
  Widget build(BuildContext context) => DefaultTabController(
        length: 4,
        child: Scaffold(
          appBar: AppBar(
            title: Text(name),
            bottom: const TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: [
              Tab(text: 'Matchs'), Tab(text: 'Classement'), Tab(text: 'Équipes'), Tab(text: 'Buteurs'),
            ]),
          ),
          body: TabBarView(children: [
            MatchesListScreen(api: api, title: name, competition: competitionId, embedded: true),
            StandingsView(api: api, competitionId: competitionId),
            _Teams(api: api, competitionId: competitionId),
            _Scorers(api: api, competitionId: competitionId),
          ]),
        ),
      );
}

class _Teams extends StatelessWidget {
  final ApiClient api;
  final String competitionId;
  const _Teams({required this.api, required this.competitionId});
  @override
  Widget build(BuildContext context) => FutureBuilder<List<Map<String, dynamic>>>(
        future: api.competitionTeams(competitionId),
        builder: (context, s) {
          if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (s.hasError) return Center(child: Text('${s.error}'));
          final teams = s.data!;
          if (teams.isEmpty) return const Unavailable('Aucune équipe connue pour cette compétition (aucun match synchronisé).');
          return ListView(children: [
            for (final t in teams)
              ListTile(
                leading: Crest(name: '${t['name']}', logoUrl: t['logo_url'] as String?, size: 32),
                title: Text('${t['name']}'),
                trailing: const Icon(Icons.chevron_right, color: AppColors.muted),
                onTap: () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => TeamScreen(api: api, teamId: t['id'] as String, name: '${t['name']}', logoUrl: t['logo_url'] as String?))),
              ),
            const SourceFooter(source: 'matchs synchronisés'),
          ]);
        },
      );
}

class _Scorers extends StatelessWidget {
  final ApiClient api;
  final String competitionId;
  const _Scorers({required this.api, required this.competitionId});
  @override
  Widget build(BuildContext context) => EnvelopeView(
        load: () => api.scorers(competitionId),
        unavailableText: '',
        builder: (context, env) {
          final raw = env['data'];
          final list = (raw is List ? raw : (raw as Map?)?['scorers'] as List?)?.cast<Map>() ?? const <Map>[];
          if (list.isEmpty) return Unavailable('${env['reason'] ?? 'Meilleurs buteurs et passeurs non disponibles.'}');
          String n(Object? v) => v == null ? '—' : '$v';
          return ListView(children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(16, 12, 16, 4),
              child: Row(children: [
                SizedBox(width: 36), Expanded(child: Text('Joueur', style: TextStyle(color: AppColors.muted, fontSize: 12))),
                SizedBox(width: 44, child: Text('Buts', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted, fontSize: 12))),
                SizedBox(width: 44, child: Text('Passes', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted, fontSize: 12))),
                SizedBox(width: 44, child: Text('Pen.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted, fontSize: 12))),
              ]),
            ),
            for (final r in list)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                child: Row(children: [
                  SizedBox(width: 36, child: Text('${r['rank']}', style: display(18))),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${r['player']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                    Text('${r['team']}', style: const TextStyle(color: AppColors.muted, fontSize: 12)),
                  ])),
                  SizedBox(width: 44, child: Text(n(r['goals']), textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w700))),
                  SizedBox(width: 44, child: Text(n(r['assists']), textAlign: TextAlign.center)),
                  SizedBox(width: 44, child: Text(n(r['penalties']), textAlign: TextAlign.center)),
                ]),
              ),
            SourceFooter(source: env['source'] as String?, fetchedAt: env['fetchedAt'] as String?),
          ]);
        },
      );
}
