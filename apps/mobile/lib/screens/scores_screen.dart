import 'dart:async';
import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/match_card.dart';
import 'competition_screen.dart';
import 'match_detail_screen.dart';

/// Matchs d'un jour, groupés par compétition, avec filtres Tous / En direct / Terminés / À venir.
class ScoresScreen extends StatefulWidget {
  final ApiClient api;
  const ScoresScreen({super.key, required this.api});
  @override
  State<ScoresScreen> createState() => _ScoresScreenState();
}

class _ScoresScreenState extends State<ScoresScreen> {
  late DateTime _day = _today();
  String _filter = 'all';
  List<MatchItem> _all = [];
  bool _loading = true;
  String? _error;
  Timer? _timer;

  static DateTime _today() { final n = DateTime.now(); return DateTime(n.year, n.month, n.day); }

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) { if (_day == _today()) _load(silent: true); });
  }

  @override
  void dispose() { _timer?.cancel(); super.dispose(); }

  Future<void> _load({bool silent = false}) async {
    if (!silent) setState(() { _loading = true; _error = null; });
    try {
      final m = await widget.api.schedule(_day);
      if (mounted) setState(() => _all = m);
    } on ApiException catch (e) {
      if (!silent && mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _go(DateTime d) { _day = DateTime(d.year, d.month, d.day); _load(); }

  String _dayLabel() {
    final diff = _day.difference(_today()).inDays;
    if (diff == 0) return "Aujourd'hui";
    if (diff == -1) return 'Hier';
    if (diff == 1) return 'Demain';
    return '${_day.day.toString().padLeft(2, '0')}/${_day.month.toString().padLeft(2, '0')}/${_day.year}';
  }

  List<MatchItem> get _filtered => _all.where((m) => switch (_filter) {
        'live' => m.status == MatchStatus.live,
        'finished' => m.status == MatchStatus.finished,
        'scheduled' => m.status == MatchStatus.scheduled,
        _ => true,
      }).toList();

  @override
  Widget build(BuildContext context) {
    final groups = <String, List<MatchItem>>{};
    for (final m in _filtered) { (groups['${m.sportSlug}|${m.competitionId}|${m.competition}'] ??= []).add(m); }
    // En direct d'abord, puis ordre alphabétique des compétitions.
    final keys = groups.keys.toList()
      ..sort((a, b) {
        final la = groups[a]!.any((m) => m.status == MatchStatus.live) ? 0 : 1;
        final lb = groups[b]!.any((m) => m.status == MatchStatus.live) ? 0 : 1;
        return la != lb ? la - lb : a.compareTo(b);
      });
    return Scaffold(
      appBar: AppBar(title: const Text('Scores')),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 4, 8, 0),
          child: Row(children: [
            IconButton(tooltip: 'Jour précédent', icon: const Icon(Icons.chevron_left), onPressed: () => _go(_day.subtract(const Duration(days: 1)))),
            Expanded(
              child: TextButton(
                onPressed: () async {
                  final d = await showDatePicker(context: context, initialDate: _day, firstDate: DateTime(2020), lastDate: DateTime(2100));
                  if (d != null) _go(d);
                },
                child: Text(_dayLabel(), style: display(22)),
              ),
            ),
            IconButton(tooltip: 'Jour suivant', icon: const Icon(Icons.chevron_right), onPressed: () => _go(_day.add(const Duration(days: 1)))),
          ]),
        ),
        SizedBox(
          height: 48,
          child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 12), children: [
            for (final f in const [('all', 'Tous'), ('live', 'En direct'), ('finished', 'Terminés'), ('scheduled', 'À venir')])
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: ChoiceChip(label: Text(f.$2), selected: _filter == f.$1, onSelected: (_) => setState(() => _filter = f.$1)),
              ),
          ]),
        ),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : _error != null
                  ? Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                      Text(_error!), const SizedBox(height: 8), FilledButton(onPressed: _load, child: const Text('Réessayer')),
                    ]))
                  : keys.isEmpty
                      ? const Center(child: Text('Aucun match pour ce jour et ce filtre'))
                      : RefreshIndicator(
                          onRefresh: _load,
                          child: ListView(padding: const EdgeInsets.only(bottom: 24), children: [
                            for (final k in keys) ...[
                              _header(groups[k]!.first),
                              for (final m in groups[k]!)
                                Padding(
                                  padding: const EdgeInsets.symmetric(horizontal: 12),
                                  child: MatchCard(match: m, onTap: () => Navigator.of(context).push(
                                      MaterialPageRoute(builder: (_) => MatchDetailScreen(match: m, api: widget.api)))),
                                ),
                            ],
                          ]),
                        ),
        ),
      ]),
    );
  }

  Widget _header(MatchItem m) => InkWell(
        onTap: m.competitionId == null ? null : () => Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => CompetitionScreen(api: widget.api, competitionId: m.competitionId!, name: m.competition))),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 6),
          child: Row(children: [
            Expanded(child: Text(m.competition, style: display(20))),
            const Icon(Icons.chevron_right, color: AppColors.muted, size: 20),
          ]),
        ),
      );
}
