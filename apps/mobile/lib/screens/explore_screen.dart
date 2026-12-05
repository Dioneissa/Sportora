import 'dart:async';
import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../theme.dart';
import 'competition_screen.dart';
import 'matches_list_screen.dart';

/// Explorer : recherche d'équipes/compétitions, sports avec nombre de matchs en direct, compétitions actives.
class ExploreScreen extends StatefulWidget {
  final ApiClient api;
  const ExploreScreen({super.key, required this.api});
  @override
  State<ExploreScreen> createState() => _ExploreScreenState();
}

class _ExploreScreenState extends State<ExploreScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;
  List<Sport> _sports = [];
  Map<String, int> _live = {};
  List<PopularCompetition> _popular = [];
  SearchResults? _results;
  Map<String, Set<String>> _fav = {'team': {}, 'competition': {}, 'sport': {}};
  bool _loading = true, _searching = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final r = await Future.wait([widget.api.sports(), widget.api.matches(status: 'live'), widget.api.popularCompetitions()]);
      final live = <String, int>{};
      for (final m in r[1] as List<MatchItem>) {
        live[m.sportSlug] = (live[m.sportSlug] ?? 0) + 1;
      }
      if (!mounted) return;
      setState(() {
        _sports = r[0] as List<Sport>;
        _live = live;
        _popular = r[2] as List<PopularCompetition>;
      });
      unawaited(_loadFavorites());
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  /// Sans connexion, la liste reste vide : les cœurs demandent alors de se connecter.
  Future<void> _loadFavorites() async {
    try {
      final f = await widget.api.favoriteIds();
      if (mounted) setState(() => _fav = f);
    } on ApiException catch (_) {}
  }

  void _onChanged(String q) {
    _debounce?.cancel();
    if (q.trim().length < 2) {
      setState(() { _results = null; _searching = false; });
      return;
    }
    setState(() => _searching = true);
    _debounce = Timer(const Duration(milliseconds: 400), () async {
      try {
        final r = await widget.api.search(q.trim());
        if (mounted && _controller.text.trim() == q.trim()) setState(() { _results = r; _searching = false; });
      } on ApiException catch (e) {
        if (mounted) setState(() { _searching = false; _error = e.message; });
      }
    });
  }

  Future<void> _toggle(SearchHit h) async {
    final on = !(_fav[h.kind]?.contains(h.id) ?? false);
    try {
      await widget.api.setFavorite(h.kind, h.id, on);
      setState(() => on ? _fav[h.kind]!.add(h.id) : _fav[h.kind]!.remove(h.id));
    } on ApiException catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(e.unauthorized ? 'Connectez-vous pour suivre vos équipes' : e.message)));
    }
  }

  void _open(String title, {String? sport, String? competition, String? team}) =>
      Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => competition != null
              ? CompetitionScreen(api: widget.api, competitionId: competition, name: title)
              : MatchesListScreen(api: widget.api, title: title, sport: sport, competition: competition, team: team)));

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Explorer')),
        body: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: TextField(
              controller: _controller,
              onChanged: _onChanged,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                hintText: 'Équipe, compétition…',
                prefixIcon: const Icon(Icons.search),
                suffixIcon: _controller.text.isEmpty
                    ? null
                    : IconButton(
                        tooltip: 'Effacer',
                        icon: const Icon(Icons.close),
                        onPressed: () { _controller.clear(); _onChanged(''); }),
                filled: true,
                fillColor: AppColors.surface,
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: AppColors.line)),
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: const BorderSide(color: AppColors.line)),
              ),
            ),
          ),
          Expanded(child: _body()),
        ]),
      );

  Widget _body() {
    if (_results != null || _searching) return _searchBody();
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) {
      return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
        Text(_error!), const SizedBox(height: 8),
        FilledButton(onPressed: _load, child: const Text('Réessayer')),
      ]));
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 24), children: [
        LayoutBuilder(builder: (context, c) {
          final cols = c.maxWidth >= 800 ? 5 : 3;
          return GridView.count(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            crossAxisCount: cols,
            mainAxisSpacing: 9,
            crossAxisSpacing: 9,
            childAspectRatio: 1.45,
            children: [for (final s in _sports) _SportTile(sport: s, live: _live[s.slug] ?? 0, onTap: () => _open(s.name, sport: s.slug))],
          );
        }),
        const SizedBox(height: 22),
        Text('COMPÉTITIONS ACTIVES', style: display(20, spacing: 1)),
        const SizedBox(height: 8),
        if (_popular.isEmpty)
          const Padding(padding: EdgeInsets.all(8), child: Text('Aucune compétition active', style: TextStyle(color: AppColors.muted)))
        else
          Card(
            child: Column(children: [
              for (var i = 0; i < _popular.length; i++) ...[
                if (i > 0) const Divider(height: 1),
                ListTile(
                  title: Text(_popular[i].name, style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(_popular[i].sport, style: const TextStyle(color: AppColors.muted)),
                  trailing: _popular[i].live > 0
                      ? Text('● ${_popular[i].live} en direct', style: const TextStyle(color: AppColors.live, fontWeight: FontWeight.w700, fontSize: 12))
                      : Text('${_popular[i].matches} matchs', style: const TextStyle(color: AppColors.muted, fontSize: 12)),
                  onTap: () => _open(_popular[i].name, competition: _popular[i].id),
                ),
              ],
            ]),
          ),
      ]),
    );
  }

  Widget _searchBody() {
    final r = _results;
    if (r == null) return const Center(child: CircularProgressIndicator());
    if (r.isEmpty) return const Center(child: Text('Aucun résultat', style: TextStyle(color: AppColors.muted)));
    Widget row(SearchHit h) => ListTile(
          leading: h.kind == 'team'
              ? Crest(name: h.name, logoUrl: h.logoUrl, size: 36)
              : const CircleAvatar(radius: 18, backgroundColor: AppColors.surface2, child: Icon(Icons.emoji_events_outlined, size: 18, color: AppColors.muted)),
          title: Text(h.name, style: const TextStyle(fontWeight: FontWeight.w600)),
          subtitle: Text(h.sport ?? '', style: const TextStyle(color: AppColors.muted)),
          trailing: IconButton(
            tooltip: (_fav[h.kind]?.contains(h.id) ?? false) ? 'Ne plus suivre' : 'Suivre',
            icon: Icon((_fav[h.kind]?.contains(h.id) ?? false) ? Icons.favorite : Icons.favorite_border,
                color: (_fav[h.kind]?.contains(h.id) ?? false) ? AppColors.live : AppColors.muted),
            onPressed: () => _toggle(h),
          ),
          onTap: () => h.kind == 'team' ? _open(h.name, team: h.id) : _open(h.name, competition: h.id),
        );
    return ListView(children: [
      if (r.teams.isNotEmpty) ...[
        const Padding(padding: EdgeInsets.fromLTRB(16, 8, 16, 0), child: Text('ÉQUIPES', style: TextStyle(color: AppColors.muted, fontSize: 12, fontWeight: FontWeight.w700))),
        for (final h in r.teams) row(h),
      ],
      if (r.competitions.isNotEmpty) ...[
        const Padding(padding: EdgeInsets.fromLTRB(16, 12, 16, 0), child: Text('COMPÉTITIONS', style: TextStyle(color: AppColors.muted, fontSize: 12, fontWeight: FontWeight.w700))),
        for (final h in r.competitions) row(h),
      ],
    ]);
  }
}

class _SportTile extends StatelessWidget {
  final Sport sport;
  final int live;
  final VoidCallback onTap;
  const _SportTile({required this.sport, required this.live, required this.onTap});
  @override
  Widget build(BuildContext context) => Card(
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          focusColor: AppColors.accent.withValues(alpha: 0.18),
          child: Padding(
            padding: const EdgeInsets.all(10),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              Text(sport.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
              Text(live > 0 ? '● $live en direct' : '—',
                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: live > 0 ? AppColors.live : AppColors.muted)),
            ]),
          ),
        ),
      );
}
