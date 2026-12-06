import 'dart:async';
import 'package:flutter/material.dart';
import '../config.dart';
import '../models/tv.dart';
import '../services/api_client.dart';
import '../theme.dart';
import 'login_screen.dart';
import 'tv_channel_screen.dart';

/// Rubrique « Chaînes TV » : recherche (nom), filtres (pays, langue, catégorie, en direct, favoris), historique.
/// Le catalogue vient du serveur : une chaîne sans droits valides pour ce visiteur n'y figure pas.
class ChannelsScreen extends StatefulWidget {
  final ApiClient api;
  const ChannelsScreen({super.key, required this.api});
  @override
  State<ChannelsScreen> createState() => _ChannelsScreenState();
}

class _ChannelsScreenState extends State<ChannelsScreen> {
  final _q = TextEditingController();
  Timer? _debounce;
  String? _country, _language, _category;
  bool _live = false, _favs = false;
  late Future<List<TvChannel>> _f = _load();
  Future<List<TvChannel>> _history = Future.value(const []);
  List<TvChannel> _options = const []; // valeurs de filtre issues du catalogue complet (jamais inventées)
  final _fav = <String, bool>{};

  bool get _filtered => _q.text.trim().isNotEmpty || _country != null || _language != null || _category != null || _live || _favs;

  @override
  void initState() {
    super.initState();
    _history = widget.api.tvHistory().then((v) => v, onError: (_) => const <TvChannel>[]); // sans compte : pas d'historique
  }

  @override
  void dispose() { _debounce?.cancel(); _q.dispose(); super.dispose(); }

  Future<List<TvChannel>> _load() async {
    final wasFiltered = _filtered;
    final r = await widget.api.tvChannels(q: _q.text, country: _country, language: _language, category: _category, live: _live, favorites: _favs);
    if (!wasFiltered) _options = r;
    return r;
  }

  void _refresh() => setState(() { _f = _load(); });

  void _onSearch(String _) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _refresh);
  }

  List<String> _distinct(Iterable<String?> v) => (v.whereType<String>().where((s) => s.isNotEmpty).toSet().toList()..sort());

  Future<void> _pick(String title, List<(String?, String)> options, String? current, void Function(String?) set) async {
    final chosen = await showModalBottomSheet<(String?,)>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          Padding(padding: const EdgeInsets.all(16), child: Text(title, style: display(22))),
          ListTile(title: const Text('Tous'), selected: current == null, onTap: () => Navigator.pop(ctx, (null,))),
          for (final o in options) ListTile(title: Text(o.$2), selected: o.$1 == current, onTap: () => Navigator.pop(ctx, (o.$1,))),
        ]),
      ),
    );
    if (chosen == null) return;
    set(chosen.$1);
    _refresh();
  }

  Future<void> _toggleFav(TvChannel c) async {
    final now = !(_fav[c.id] ?? c.favorite);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _fav[c.id] = now);
    try {
      await widget.api.tvSetFavorite(c.id, now);
    } on ApiException catch (e) {
      if (mounted) setState(() => _fav[c.id] = !now);
      messenger.showSnackBar(SnackBar(
        content: Text(e.unauthorized ? 'Connectez-vous pour utiliser les favoris.' : e.message),
        action: e.unauthorized && Config.authEnabled
            ? SnackBarAction(label: 'Se connecter', onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const LoginScreen())))
            : null,
      ));
    }
  }

  Future<void> _open(TvChannel c) async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => TvChannelScreen(api: widget.api, channel: c)));
    if (mounted) { _fav.clear(); _refresh(); setState(() { _history = widget.api.tvHistory().then((v) => v, onError: (_) => const <TvChannel>[]); }); }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Chaînes TV')),
        body: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: TextField(
              controller: _q,
              onChanged: _onSearch,
              textInputAction: TextInputAction.search,
              decoration: InputDecoration(
                hintText: 'Rechercher une chaîne',
                prefixIcon: const Icon(Icons.search),
                suffixIcon: _q.text.isEmpty ? null : IconButton(icon: const Icon(Icons.close), onPressed: () { _q.clear(); _refresh(); }),
                isDense: true,
              ),
            ),
          ),
          SizedBox(height: 44, child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 16), children: [
            FilterChip(label: const Text('En direct'), selected: _live, onSelected: (v) { _live = v; _refresh(); }),
            const SizedBox(width: 8),
            FilterChip(label: const Text('Favoris'), selected: _favs, onSelected: (v) { _favs = v; _refresh(); }),
            const SizedBox(width: 8),
            _chip('Pays', _country, () => _pick('Pays', [for (final c in _distinct(_options.map((e) => e.country))) (c, c)], _country, (v) => _country = v)),
            const SizedBox(width: 8),
            _chip('Langue', _language == null ? null : languageLabel(_language!), () => _pick('Langue', [for (final l in _distinct(_options.expand((e) => e.languages))) (l, languageLabel(l))], _language, (v) => _language = v)),
            const SizedBox(width: 8),
            _chip('Catégorie', _category == null ? null : categoryLabel(_category), () => _pick('Catégorie', [for (final c in _distinct(_options.map((e) => e.category))) (c, categoryLabel(c))], _category, (v) => _category = v)),
          ])),
          Expanded(child: FutureBuilder<List<TvChannel>>(
            future: _f,
            builder: (context, snap) {
              if (snap.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
              if (snap.hasError) {
                final e = snap.error;
                return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(e is ApiException && e.status == 400 && _favs ? 'Connectez-vous pour voir vos favoris.' : '$e', textAlign: TextAlign.center),
                  const SizedBox(height: 8),
                  FilledButton(onPressed: () { if (_favs && e is ApiException && e.status == 400) _favs = false; _refresh(); }, child: Text(_favs ? 'Voir toutes les chaînes' : 'Réessayer')),
                ]));
              }
              final list = snap.data!;
              if (list.isEmpty) {
                return Center(child: Padding(padding: const EdgeInsets.all(32), child: Text(
                  _filtered ? 'Aucune chaîne ne correspond à votre recherche.' : 'Aucune chaîne disponible pour le moment dans votre pays.',
                  textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted))));
              }
              return ListView(children: [
                if (!_filtered) _historyRow(),
                for (final c in list) _tile(c),
                const Padding(
                  padding: EdgeInsets.all(16),
                  child: Text('La disponibilité d’une chaîne dépend de votre pays et de votre abonnement.', style: TextStyle(fontSize: 12, color: AppColors.muted)),
                ),
              ]);
            },
          )),
        ]),
      );

  Widget _chip(String label, String? value, VoidCallback onTap) => ActionChip(
        avatar: Icon(value == null ? Icons.arrow_drop_down : Icons.check, size: 18),
        label: Text(value == null ? label : '$label : $value'),
        backgroundColor: value == null ? null : AppColors.accent.withValues(alpha: 0.18),
        onPressed: onTap,
      );

  Widget _historyRow() => FutureBuilder<List<TvChannel>>(
        future: _history,
        builder: (context, s) {
          final h = s.data ?? const <TvChannel>[];
          if (h.isEmpty) return const SizedBox.shrink();
          return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Padding(padding: EdgeInsets.fromLTRB(16, 8, 16, 6), child: Text('RÉCEMMENT REGARDÉES', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, letterSpacing: 0.6, color: AppColors.muted))),
            SizedBox(height: 92, child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 12), children: [
              for (final c in h)
                InkWell(
                  onTap: () => _open(c),
                  focusColor: AppColors.accent.withValues(alpha: 0.18),
                  child: SizedBox(width: 84, child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                    Crest(name: c.name, logoUrl: c.logoUrl, size: 44),
                    const SizedBox(height: 6),
                    Text(c.name, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: const TextStyle(fontSize: 11)),
                  ])),
                ),
            ])),
            const Divider(height: 1),
          ]);
        },
      );

  Widget _tile(TvChannel c) {
    final fav = _fav[c.id] ?? c.favorite;
    final info = [if (c.country != null) c.country!, ...c.languages.map(languageLabel), if (c.category != null) categoryLabel(c.category)].join(' · ');
    return ListTile(
      focusColor: AppColors.accent.withValues(alpha: 0.18),
      leading: Crest(name: c.name, logoUrl: c.logoUrl, size: 40),
      title: Row(children: [
        Flexible(child: Text(c.name, overflow: TextOverflow.ellipsis)),
        if (c.live) ...[const SizedBox(width: 8), const _LiveDot()],
        if (c.locked) ...[const SizedBox(width: 6), const Icon(Icons.lock_outline, size: 16, color: AppColors.accent)],
      ]),
      subtitle: info.isEmpty ? null : Text(info, style: const TextStyle(color: AppColors.muted)),
      trailing: IconButton(tooltip: fav ? 'Retirer des favoris' : 'Ajouter aux favoris', icon: Icon(fav ? Icons.favorite : Icons.favorite_border, color: fav ? AppColors.accent : null), onPressed: () => _toggleFav(c)),
      onTap: () => _open(c),
    );
  }
}

class _LiveDot extends StatelessWidget {
  const _LiveDot();
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(color: AppColors.live, borderRadius: BorderRadius.circular(6)),
        child: const Text('DIRECT', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w800, color: Colors.white)),
      );
}
