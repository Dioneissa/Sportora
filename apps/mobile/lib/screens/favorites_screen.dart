import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/match_card.dart';
import 'login_screen.dart';
import 'matches_list_screen.dart';

/// Favoris : équipes (avec leur prochain match), compétitions et sports suivis. Exige une connexion.
class FavoritesScreen extends StatefulWidget {
  final ApiClient api;
  const FavoritesScreen({super.key, required this.api});
  @override
  State<FavoritesScreen> createState() => _FavoritesScreenState();
}

class _FavoritesScreenState extends State<FavoritesScreen> {
  Favorites? _fav;
  bool _loading = true, _needsLogin = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; _needsLogin = false; });
    try {
      final f = await widget.api.favorites();
      if (mounted) setState(() => _fav = f);
    } on ApiException catch (e) {
      if (mounted) setState(() { if (e.unauthorized) { _needsLogin = true; } else { _error = e.message; } });
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _remove(String kind, String id) async {
    try {
      await widget.api.setFavorite(kind, id, false);
      await _load();
    } on ApiException catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
    }
  }

  void _open(String title, {String? competition, String? team, String? sport}) =>
      Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => MatchesListScreen(api: widget.api, title: title, competition: competition, team: team, sport: sport)));

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Favoris')),
        body: _body(),
      );

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_needsLogin) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.favorite_border, size: 40, color: AppColors.muted),
            const SizedBox(height: 12),
            const Text('Connectez-vous pour retrouver vos équipes et compétitions favorites.', textAlign: TextAlign.center),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () async {
                final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const LoginScreen()));
                if (ok == true) await _load();
              },
              child: const Text('Se connecter'),
            ),
          ]),
        ),
      );
    }
    if (_error != null) {
      return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
        Text(_error!), const SizedBox(height: 8),
        FilledButton(onPressed: _load, child: const Text('Réessayer')),
      ]));
    }
    final f = _fav!;
    if (f.isEmpty) {
      return const Center(
          child: Padding(
              padding: EdgeInsets.all(24),
              child: Text('Aucun favori pour le moment. Ajoutez des équipes depuis l’onglet Explorer.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted))));
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 24), children: [
        if (f.teams.isNotEmpty) ...[
          Text('MES ÉQUIPES', style: display(20, spacing: 1)),
          const SizedBox(height: 8),
          Card(
            child: Column(children: [
              for (var i = 0; i < f.teams.length; i++) ...[
                if (i > 0) const Divider(height: 1),
                _teamRow(f.teams[i]),
              ],
            ]),
          ),
        ],
        if (f.competitions.isNotEmpty) ...[
          const SizedBox(height: 22),
          Text('COMPÉTITIONS SUIVIES', style: display(20, spacing: 1)),
          const SizedBox(height: 8),
          Card(
            child: Column(children: [
              for (var i = 0; i < f.competitions.length; i++) ...[
                if (i > 0) const Divider(height: 1),
                ListTile(
                  title: Text(f.competitions[i].name, style: const TextStyle(fontWeight: FontWeight.w600)),
                  trailing: IconButton(
                      tooltip: 'Ne plus suivre',
                      icon: const Icon(Icons.favorite, color: AppColors.live),
                      onPressed: () => _remove('competition', f.competitions[i].id)),
                  onTap: () => _open(f.competitions[i].name, competition: f.competitions[i].id),
                ),
              ],
            ]),
          ),
        ],
      ]),
    );
  }

  Widget _teamRow(FavoriteTeam t) {
    final n = t.next;
    Widget? sub;
    if (n != null) {
      sub = n.status == MatchStatus.live
          ? const Align(alignment: Alignment.centerLeft, child: LiveBadge())
          : Text('${formatKickoff(n.startsAt)} · contre ${n.opponent}', style: const TextStyle(color: AppColors.muted));
    } else {
      sub = const Text('Pas de match prévu', style: TextStyle(color: AppColors.muted));
    }
    return ListTile(
      leading: Crest(name: t.name, logoUrl: t.logoUrl, size: 40),
      title: Text(t.name, style: const TextStyle(fontWeight: FontWeight.w700)),
      subtitle: Padding(padding: const EdgeInsets.only(top: 2), child: sub),
      trailing: IconButton(
          tooltip: 'Ne plus suivre',
          icon: const Icon(Icons.favorite, color: AppColors.live),
          onPressed: () => _remove('team', t.id)),
      onTap: () => _open(t.name, team: t.id),
    );
  }
}
