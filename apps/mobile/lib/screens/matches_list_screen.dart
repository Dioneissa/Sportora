import 'dart:async';
import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../widgets/match_grid.dart';

/// Matchs d'un sport, d'une compétition ou d'une équipe ; rafraîchis toutes les 30 s.
class MatchesListScreen extends StatefulWidget {
  final ApiClient api;
  final String title;
  final String? sport, competition, team;
  /// Intégré dans un onglet : pas de barre d'application propre.
  final bool embedded;
  const MatchesListScreen({super.key, required this.api, required this.title, this.sport, this.competition, this.team, this.embedded = false});
  @override
  State<MatchesListScreen> createState() => _MatchesListScreenState();
}

class _MatchesListScreenState extends State<MatchesListScreen> {
  List<MatchItem> _matches = [];
  bool _loading = true;
  String? _error;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) => _load(silent: true));
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    if (!silent) setState(() { _loading = true; _error = null; });
    try {
      final m = await widget.api.matches(sport: widget.sport, competition: widget.competition, team: widget.team);
      if (!mounted) return;
      setState(() => _matches = m);
    } on ApiException catch (e) {
      if (!silent && mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: widget.embedded ? null : AppBar(title: Text(widget.title)),
        body: _loading
            ? const Center(child: CircularProgressIndicator())
            : _error != null
                ? Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(_error!), const SizedBox(height: 8),
                    FilledButton(onPressed: _load, child: const Text('Réessayer')),
                  ]))
                : _matches.isEmpty
                    ? const Center(child: Text('Aucun match pour le moment'))
                    : MatchGrid(matches: _matches, api: widget.api, onRefresh: _load),
      );
}
