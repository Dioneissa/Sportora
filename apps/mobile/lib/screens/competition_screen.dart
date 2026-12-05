import 'package:flutter/material.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/data_states.dart';
import '../widgets/standings_view.dart';
import 'matches_list_screen.dart';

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
                onTap: () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => MatchesListScreen(api: api, title: '${t['name']}', team: t['id'] as String))),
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
          final d = env['data'] as Map?;
          final list = (d?['scorers'] as List?)?.cast<Map>() ?? const [];
          if (list.isEmpty) return Unavailable('${env['reason'] ?? 'Meilleurs buteurs et passeurs non disponibles.'}');
          return ListView(children: [
            for (final r in list)
              ListTile(
                leading: Text('${r['rank']}', style: display(20)),
                title: Text('${r['player']}'),
                subtitle: Text('${r['team']}'),
                trailing: Text('${r['goals']} but(s)${r['assists'] != null ? ' · ${r['assists']} passe(s)' : ''}'),
              ),
            SourceFooter(source: env['source'] as String?, fetchedAt: env['fetchedAt'] as String?),
          ]);
        },
      );
}
