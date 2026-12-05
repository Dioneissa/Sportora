import 'package:flutter/material.dart';
import '../services/api_client.dart';
import '../theme.dart';
import 'data_states.dart';

Color? _hex(String? h) {
  if (h == null) return null;
  final v = int.tryParse(h.replaceFirst('#', ''), radix: 16);
  return v == null || h.replaceFirst('#', '').length != 6 ? null : Color(0xFF000000 | v);
}

/// Classement d'une compétition (général / domicile / extérieur selon ce que la source fournit).
class StandingsView extends StatefulWidget {
  final ApiClient api;
  final String competitionId;
  final Set<String> highlight; // noms d'équipes à mettre en évidence
  const StandingsView({super.key, required this.api, required this.competitionId, this.highlight = const {}});
  @override
  State<StandingsView> createState() => _StandingsViewState();
}

class _StandingsViewState extends State<StandingsView> {
  String _scope = 'overall';
  static const _labels = {'overall': 'Général', 'home': 'Domicile', 'away': 'Extérieur'};

  @override
  Widget build(BuildContext context) => Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
          child: Row(children: [
            for (final e in _labels.entries)
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(
                    label: Text(e.value), selected: _scope == e.key, onSelected: (_) => setState(() => _scope = e.key)),
              ),
          ]),
        ),
        Expanded(
          child: EnvelopeView(
            key: ValueKey(_scope),
            load: () => widget.api.standings(widget.competitionId, scope: _scope),
            unavailableText: 'Classement non disponible',
            builder: (context, env) {
              final groups = ((env['groups'] ?? const []) as List).cast<Map>();
              if (groups.isEmpty) {
                return Unavailable(env['scopeAvailable'] == false && env['state'] == 'ok'
                    ? 'Le classement ${_labels[_scope]!.toLowerCase()} n\'est pas fourni par la source (${env['source']}).'
                    : 'Aucun classement disponible pour cette compétition.');
              }
              return ListView(children: [
                if (env['season'] != null && '${env['season']}'.isNotEmpty)
                  Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 0), child: Text('Saison ${env['season']}', style: const TextStyle(color: AppColors.muted))),
                for (final g in groups) _group(g.cast<String, dynamic>()),
                _legend(groups),
                SourceFooter(source: env['source'] as String?, fetchedAt: env['fetchedAt'] as String?, stale: env['stale'] == true),
              ]);
            },
          ),
        ),
      ]);

  Widget _group(Map<String, dynamic> g) {
    final rows = (g['rows'] as List).cast<Map>();
    const w = 30.0;
    Widget h(String t) => SizedBox(width: w, child: Text(t, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted, fontSize: 12)));
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 12, 8, 0),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if ('${g['name']}'.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(8, 0, 8, 6), child: Text('${g['name']}', style: display(18))),
        Row(children: [
          const SizedBox(width: 36), const Expanded(child: Text('Équipe', style: TextStyle(color: AppColors.muted, fontSize: 12))),
          h('J'), h('G'), h('N'), h('P'), h('Diff'), SizedBox(width: 36, child: Text('Pts', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted, fontSize: 12, fontWeight: FontWeight.w700))),
        ]),
        const Divider(height: 8),
        for (final r in rows) _row(r.cast<String, dynamic>(), w),
      ]),
    );
  }

  String _n(Object? v) => v == null ? '–' : '$v';

  Widget _row(Map<String, dynamic> r, double w) {
    final zone = r['zone'] as Map?;
    final c = _hex(zone?['color'] as String?);
    Widget cell(Object? v) => SizedBox(width: w, child: Text(_n(v), textAlign: TextAlign.center));
    final hl = widget.highlight.contains(r['teamName']);
    return Container(
      color: hl ? AppColors.accent.withValues(alpha: 0.12) : null,
      padding: const EdgeInsets.symmetric(vertical: 7),
      child: Row(children: [
        Container(width: 4, height: 22, color: c ?? Colors.transparent),
        SizedBox(width: 28, child: Text('${r['rank']}', textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w700))),
        Crest(name: '${r['teamName']}', logoUrl: r['teamLogo'] as String?, size: 22),
        const SizedBox(width: 8),
        Expanded(child: Text('${r['teamName']}', overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: hl ? FontWeight.w800 : FontWeight.w500))),
        cell(r['played']), cell(r['won']), cell(r['drawn']), cell(r['lost']), cell(r['goalDiff']),
        SizedBox(width: 36, child: Text(_n(r['points']), textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w800))),
      ]),
    );
  }

  Widget _legend(List<Map> groups) {
    final seen = <String, Color?>{};
    for (final g in groups) {
      for (final r in (g['rows'] as List).cast<Map>()) {
        final z = r['zone'] as Map?;
        if (z != null) seen['${z['label']}'] = _hex(z['color'] as String?);
      }
    }
    if (seen.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: Wrap(spacing: 14, runSpacing: 6, children: [
        for (final e in seen.entries)
          Row(mainAxisSize: MainAxisSize.min, children: [
            Container(width: 10, height: 10, color: e.value ?? AppColors.muted), const SizedBox(width: 6),
            Text(e.key, style: const TextStyle(fontSize: 12, color: AppColors.muted)),
          ]),
      ]),
    );
  }
}
