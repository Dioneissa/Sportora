import 'package:flutter/material.dart';
import '../theme.dart';
import 'data_states.dart';

/// Onglets d'information d'un match, alimentés par `GET /matches/:id/details`.
/// Une section absente de `coverage` affiche « non fourni par la source » : rien n'est inventé.
typedef Json = Map<String, dynamic>;

Widget _section(Json env, String key, String missing, Widget Function(Json d) build) {
  final d = env['data'] as Json?;
  if (d == null) return Unavailable(env['state'] == 'error' ? 'La source de données ne répond pas.' : 'Aucune donnée détaillée disponible pour ce match.');
  final cov = (d['coverage'] as Map?) ?? const {};
  if (cov[key] != true) return Unavailable(missing);
  return ListView(children: [build(d), SourceFooter(source: env['source'] as String?, fetchedAt: env['fetchedAt'] as String?, stale: env['stale'] == true)]);
}

IconData _icon(String k) => switch (k) {
      'goal' || 'penalty' => Icons.sports_soccer,
      'own_goal' => Icons.sports_soccer,
      'yellow' => Icons.square,
      'red' => Icons.square,
      'sub' => Icons.swap_horiz,
      'var' => Icons.videocam_outlined,
      _ => Icons.flag_outlined,
    };
Color _iconColor(String k) => k == 'yellow' ? const Color(0xFFFFD23D) : k == 'red' ? AppColors.live : k == 'own_goal' ? AppColors.live : AppColors.text;

Widget summaryTab(Json env) => _section(env, 'summary', 'Chronologie non fournie par la source.', (d) {
      final events = (d['events'] as List).cast<Map>();
      final venue = d['venue'] as Map?;
      final periods = d['periods'] as Map?;
      return Column(children: [
        if (venue != null && venue['name'] != null)
          ListTile(dense: true, leading: const Icon(Icons.stadium_outlined, size: 20),
              title: Text('${venue['name']}${venue['city'] != null ? ', ${venue['city']}' : ''}'),
              subtitle: venue['attendance'] != null ? Text('Affluence : ${venue['attendance']}') : null),
        if (d['referee'] != null) ListTile(dense: true, leading: const Icon(Icons.sports, size: 20), title: Text('Arbitre : ${d['referee']}')),
        if (periods != null) _periods(periods),
        for (final e in events) _event(e.cast<String, dynamic>()),
      ]);
    });

Widget _periods(Map p) {
  final h = (p['home'] as List).cast<String>(), a = (p['away'] as List).cast<String>();
  if (h.isEmpty && a.isEmpty) return const SizedBox.shrink();
  return Padding(
    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
    child: Text('Par période : ${h.join(' · ')}  /  ${a.join(' · ')}', style: const TextStyle(color: AppColors.muted)),
  );
}

Widget _event(Json e) {
  final kind = '${e['kind']}';
  if (kind == 'period') {
    return Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Center(child: Text('${e['text'] ?? ''} ${e['minute'] ?? ''}', style: const TextStyle(color: AppColors.muted, fontSize: 12))));
  }
  final home = e['side'] == 'home';
  final label = Column(crossAxisAlignment: home ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [
    Text('${e['player'] ?? e['text'] ?? ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
    if (e['related'] != null) Text(kind == 'sub' ? 'Sort : ${e['related']}' : 'Passe : ${e['related']}', style: const TextStyle(color: AppColors.muted, fontSize: 12)),
  ]);
  final icon = Icon(_icon(kind), size: 18, color: _iconColor(kind));
  return Padding(
    padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
    child: Row(children: [
      Expanded(child: home ? Row(mainAxisAlignment: MainAxisAlignment.end, children: [Flexible(child: label), const SizedBox(width: 8), icon]) : const SizedBox()),
      SizedBox(width: 56, child: Text('${e['minute'] ?? ''}', textAlign: TextAlign.center, style: display(16, color: AppColors.muted))),
      Expanded(child: !home ? Row(children: [icon, const SizedBox(width: 8), Flexible(child: label)]) : const SizedBox()),
    ]),
  );
}

double? _pct(String? v) => v == null ? null : double.tryParse(v.replaceAll('%', '').replaceAll(',', '.'));

Widget statsTab(Json env) => _section(env, 'stats', 'Statistiques non fournies par la source pour ce match.', (d) {
      final rows = (d['teamStats'] as List).cast<Map>();
      return Column(children: [for (final r in rows) _statRow(r.cast<String, dynamic>())]);
    });

Widget _statRow(Json r) {
  final h = _pct(r['home'] as String?), a = _pct(r['away'] as String?);
  final total = (h ?? 0) + (a ?? 0);
  final hv = h != null && total > 0 ? h / total : 0.5;
  return Padding(
    padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
    child: Column(children: [
      Row(children: [
        Text(r['home'] as String? ?? '–', style: const TextStyle(fontWeight: FontWeight.w700)),
        Expanded(child: Text('${r['label']}', textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted, fontSize: 13))),
        Text(r['away'] as String? ?? '–', style: const TextStyle(fontWeight: FontWeight.w700)),
      ]),
      const SizedBox(height: 4),
      if (h != null && a != null)
        Row(children: [
          Expanded(flex: (hv * 1000).round().clamp(1, 999), child: Container(height: 5, color: AppColors.accent)),
          const SizedBox(width: 3),
          Expanded(flex: ((1 - hv) * 1000).round().clamp(1, 999), child: Container(height: 5, color: AppColors.surface2)),
        ]),
    ]),
  );
}

Widget lineupsTab(Json env) => _section(env, 'lineups', 'Compositions non fournies par la source (souvent publiées peu avant le match).', (d) {
      final lus = (d['lineups'] as List).cast<Map>();
      return Column(children: [
        for (final l in lus) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
            child: Row(children: [Expanded(child: Text('${l['teamName']}', style: display(20))), if (l['formation'] != null) Text('${l['formation']}', style: const TextStyle(color: AppColors.muted))]),
          ),
          for (final p in (l['players'] as List).cast<Map>().where((p) => p['starter'] == true)) _player(p),
          const Padding(padding: EdgeInsets.fromLTRB(16, 8, 16, 0), child: Align(alignment: Alignment.centerLeft, child: Text('Remplaçants', style: TextStyle(color: AppColors.muted, fontSize: 12)))),
          for (final p in (l['players'] as List).cast<Map>().where((p) => p['starter'] != true)) _player(p),
        ],
      ]);
    });

Widget _player(Map p) => ListTile(
      dense: true, visualDensity: VisualDensity.compact,
      leading: SizedBox(width: 28, child: Text('${p['jersey'] ?? ''}', textAlign: TextAlign.center, style: display(18, color: AppColors.muted))),
      title: Text('${p['name']}'),
      subtitle: p['position'] != null ? Text('${p['position']}') : null,
      trailing: p['subbedOut'] == true ? const Icon(Icons.arrow_downward, size: 16, color: AppColors.live) : p['subbedIn'] == true ? const Icon(Icons.arrow_upward, size: 16, color: AppColors.accent) : null,
    );

Widget h2hTab(Json env) {
  final d = env['data'] as Json?;
  if (d == null) return _section(env, 'h2h', '', (_) => const SizedBox());
  final cov = (d['coverage'] as Map?) ?? const {};
  if (cov['h2h'] != true && cov['form'] != true) return const Unavailable('Confrontations directes et forme non fournies par la source.');
  final h2h = d['h2h'] as Map?;
  final form = (d['form'] as List?)?.cast<Map>();
  return ListView(children: [
    if (form != null) for (final f in form) ...[
      Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 4), child: Text('Forme · ${f['teamName']}', style: display(18))),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16),
        child: Wrap(spacing: 6, children: [
          for (final r in (f['results'] as List).cast<Map>())
            Tooltip(
              message: '${r['opponent'] ?? ''} ${r['score'] ?? ''}',
              child: CircleAvatar(radius: 13, backgroundColor: r['result'] == 'W' ? AppColors.accent : r['result'] == 'L' ? AppColors.live : AppColors.surface2,
                  child: Text('${r['result']}', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w800, color: r['result'] == 'D' ? AppColors.text : AppColors.onAccent))),
            ),
        ]),
      ),
    ],
    if (h2h != null && (h2h['matches'] as List).isNotEmpty) ...[
      Padding(padding: const EdgeInsets.fromLTRB(16, 20, 16, 4), child: Text('Face-à-face', style: display(18))),
      if (h2h['summary'] != null) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text('${h2h['summary']}', style: const TextStyle(color: AppColors.muted))),
      for (final m in (h2h['matches'] as List).cast<Map>())
        ListTile(
          dense: true,
          title: Text('${m['homeName']}  ${m['homeScore'] ?? '–'} – ${m['awayScore'] ?? '–'}  ${m['awayName']}'),
          subtitle: Text('${(m['date'] as String).split('T').first}${m['competition'] != null ? ' · ${m['competition']}' : ''}'),
        ),
    ],
    SourceFooter(source: env['source'] as String?, fetchedAt: env['fetchedAt'] as String?, stale: env['stale'] == true),
  ]);
}
