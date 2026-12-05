import 'package:flutter/material.dart';
import '../services/api_client.dart';
import '../theme.dart';

/// Fiche joueur : seules les valeurs fournies par la source sont affichées, les autres « Non disponible ».
class PlayerScreen extends StatelessWidget {
  final ApiClient api;
  final String playerId;
  const PlayerScreen({super.key, required this.api, required this.playerId});

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Joueur')),
        body: FutureBuilder<Map<String, dynamic>>(
          future: api.player(playerId),
          builder: (context, s) {
            if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
            if (s.hasError) return Center(child: Text('${s.error}'));
            final p = s.data!;
            final st = (p['stats'] as Map?) ?? const {};
            final team = p['teams'] as Map?;
            String v(Object? x) => x == null || '$x'.isEmpty ? 'Non disponible' : '$x';
            Widget row(String k, Object? x) => ListTile(dense: true, title: Text(k, style: const TextStyle(color: AppColors.muted)), trailing: Text(v(x), style: const TextStyle(fontWeight: FontWeight.w600)));
            return ListView(children: [
              Padding(
                padding: const EdgeInsets.all(20),
                child: Row(children: [
                  CircleAvatar(
                    radius: 36, backgroundColor: AppColors.surface,
                    backgroundImage: p['photo_url'] == null ? null : NetworkImage('${p['photo_url']}'),
                    child: p['photo_url'] == null ? const Icon(Icons.person, size: 36, color: AppColors.muted) : null,
                  ),
                  const SizedBox(width: 16),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${p['name']}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
                    Text(team == null ? 'Équipe : Non disponible' : '${team['name']}', style: const TextStyle(color: AppColors.muted)),
                  ])),
                ]),
              ),
              row('Poste', p['position']),
              row('Numéro', p['shirt_number']),
              row('Nationalité', p['nationality']),
              row('Date de naissance', p['birth_date']),
              const Divider(),
              row('Matchs joués', st['played']), row('Buts', st['goals']), row('Passes décisives', st['assists']),
              row('Cartons jaunes', st['yellowCards']), row('Cartons rouges', st['redCards']), row('Minutes', st['minutes']),
              const Padding(padding: EdgeInsets.all(16), child: Text('Source : GOAL API', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted, fontSize: 12))),
            ]);
          },
        ),
      );
}
