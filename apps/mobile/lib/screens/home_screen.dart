import 'dart:async';
import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../config.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../widgets/match_card.dart';
import 'channels_screen.dart';
import 'login_screen.dart';
import 'match_detail_screen.dart';

class HomeScreen extends StatefulWidget {
  final ApiClient api;
  const HomeScreen({super.key, required this.api});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  List<Sport> _sports = [];
  List<MatchItem> _matches = [];
  String? _sport;
  bool _liveOnly = false, _loading = true;
  String? _error;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    // Scores en direct : rafraîchissement silencieux toutes les 30 s (le serveur met à jour chaque minute).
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
      final results = await Future.wait([
        _sports.isEmpty ? widget.api.sports() : Future.value(_sports),
        widget.api.matches(sport: _sport, status: _liveOnly ? 'live' : null),
      ]);
      if (!mounted) return;
      setState(() {
        _sports = results[0] as List<Sport>;
        _matches = results[1] as List<MatchItem>;
      });
    } on ApiException catch (e) {
      if (!silent) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _account() async {
    if (!Config.authEnabled) return;
    final auth = Supabase.instance.client.auth;
    if (auth.currentSession != null) {
      await auth.signOut();
      if (mounted) setState(() {});
    } else {
      await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const LoginScreen()));
      if (mounted) setState(() {});
    }
  }

  @override
  Widget build(BuildContext context) {
    final signedIn = Config.authEnabled && Supabase.instance.client.auth.currentSession != null;
    return Scaffold(
      appBar: AppBar(
        title: const Text('SPORTORA'),
        actions: [
          IconButton(
            tooltip: 'Chaînes en direct',
            icon: const Icon(Icons.live_tv),
            onPressed: () => Navigator.of(context)
                .push(MaterialPageRoute(builder: (_) => ChannelsScreen(api: widget.api))),
          ),
          if (Config.authEnabled)
            IconButton(
              tooltip: signedIn ? 'Se déconnecter' : 'Se connecter',
              icon: Icon(signedIn ? Icons.logout : Icons.person_outline),
              onPressed: _account,
            ),
        ],
      ),
      body: Column(children: [
        SizedBox(
          height: 56,
          child: ListView(scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8), children: [
            _chip('Tous', _sport == null, () { _sport = null; _load(); }),
            for (final s in _sports)
              _chip(s.name, _sport == s.slug, () { _sport = s.slug; _load(); }),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: Row(children: [
            FilterChip(label: const Text('En direct'), selected: _liveOnly,
                onSelected: (v) { _liveOnly = v; _load(); }),
          ]),
        ),
        Expanded(child: _body()),
      ]),
    );
  }

  Widget _chip(String label, bool selected, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 8),
        child: ChoiceChip(label: Text(label), selected: selected, onSelected: (_) => onTap()),
      );

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
        Text(_error!), const SizedBox(height: 8),
        FilledButton(onPressed: _load, child: const Text('Réessayer')),
      ]));
    }
    if (_matches.isEmpty) return const Center(child: Text('Aucun match pour le moment'));
    return RefreshIndicator(
      onRefresh: _load,
      child: LayoutBuilder(builder: (context, c) {
        // Tablette / TV : grille ; téléphone : liste.
        final cols = c.maxWidth >= 1200 ? 3 : c.maxWidth >= 800 ? 2 : 1;
        return GridView.builder(
          padding: const EdgeInsets.all(12),
          gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
              crossAxisCount: cols, mainAxisExtent: 162, crossAxisSpacing: 8, mainAxisSpacing: 8),
          itemCount: _matches.length,
          itemBuilder: (_, i) => MatchCard(
            match: _matches[i],
            onTap: () => Navigator.of(context).push(MaterialPageRoute(
                builder: (_) => MatchDetailScreen(match: _matches[i], api: widget.api))),
          ),
        );
      }),
    );
  }
}
