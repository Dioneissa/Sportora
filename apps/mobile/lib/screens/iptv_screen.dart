import 'package:flutter/material.dart';
import '../device_session.dart';
import '../models/player.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/live_player.dart';
import '../models/tv.dart';

/// Lecteur IPTV : état de l'activation de l'appareil, puis chaînes, films et séries fournis par la connexion Xtream/M3U attribuée.
/// Sans activation : code à communiquer au revendeur et bouton « Obtenir mon test » (si le test est proposé).
class IptvScreen extends StatelessWidget {
  final ApiClient api;
  final DeviceSession session;
  const IptvScreen({super.key, required this.api, required this.session});

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: session,
        builder: (context, _) {
          final a = session.access;
          if (a == null) {
            return SafeArea(child: Center(child: Padding(padding: const EdgeInsets.all(24), child: session.error != null
                ? Column(mainAxisSize: MainAxisSize.min, children: [
                    Text(session.error!, textAlign: TextAlign.center),
                    const SizedBox(height: 12),
                    OutlinedButton(onPressed: session.sync, child: const Text('Réessayer')),
                  ])
                : const CircularProgressIndicator())));
          }
          if (!a.entitled) return _Inactive(session: session, access: a);
          return _Catalog(api: api, session: session, access: a);
        },
      );
}

class _Inactive extends StatelessWidget {
  final DeviceSession session;
  final DeviceAccess access;
  const _Inactive({required this.session, required this.access});

  @override
  Widget build(BuildContext context) {
    final a = access;
    return SafeArea(
      child: ListView(padding: const EdgeInsets.all(20), children: [
        Text('IPTV', style: display(30)),
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(color: AppColors.surface, border: Border.all(color: AppColors.line), borderRadius: BorderRadius.circular(12)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(a.label, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 18)),
            if (a.message != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(a.message!, style: const TextStyle(color: AppColors.muted))),
            const SizedBox(height: 14),
            const Text("Code d'activation de cet appareil", style: TextStyle(color: AppColors.muted)),
            SelectableText(session.activationCode ?? 'Non disponible', style: display(28, color: AppColors.accent, spacing: 2)),
            const SizedBox(height: 6),
            const Text('Communiquez ce code à votre revendeur pour activer votre abonnement. Aucun compte n’est nécessaire.', style: TextStyle(color: AppColors.muted, fontSize: 13)),
          ]),
        ),
        const SizedBox(height: 16),
        if (a.trialOffered)
          FilledButton(
            onPressed: session.busy ? null : session.getTrial,
            child: Text(a.trialDays > 0 ? 'Obtenir mon test (${a.trialDays} ${a.trialDays > 1 ? 'jours' : 'jour'})' : 'Obtenir mon test'),
          ),
        if (a.trialDenied != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(a.trialDenied!, style: const TextStyle(color: AppColors.live))),
        if (session.error != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(session.error!, style: const TextStyle(color: AppColors.live))),
        const SizedBox(height: 10),
        OutlinedButton(onPressed: session.busy ? null : session.sync, child: const Text('Actualiser mon état')),
      ]),
    );
  }
}

class _Catalog extends StatefulWidget {
  final ApiClient api;
  final DeviceSession session;
  final DeviceAccess access;
  const _Catalog({required this.api, required this.session, required this.access});
  @override
  State<_Catalog> createState() => _CatalogState();
}

class _CatalogState extends State<_Catalog> with SingleTickerProviderStateMixin {
  static const _types = ['live', 'movie', 'series'];
  late final TabController _tabs = TabController(length: 3, vsync: this);
  @override
  void dispose() { _tabs.dispose(); super.dispose(); }

  @override
  Widget build(BuildContext context) {
    final a = widget.access;
    return SafeArea(
      child: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: Row(children: [
            Text('IPTV', style: display(26)),
            const SizedBox(width: 10),
            Expanded(child: Text([a.label, if (a.remainingText != null) a.remainingText!, if (a.endsAt != null) "jusqu'au ${_d(a.endsAt!)}"].join(' · '),
                style: const TextStyle(color: AppColors.muted, fontSize: 12))),
            IconButton(onPressed: widget.session.sync, icon: const Icon(Icons.sync), tooltip: 'Actualiser'),
          ]),
        ),
        TabBar(controller: _tabs, tabs: const [Tab(text: 'Direct'), Tab(text: 'Films'), Tab(text: 'Séries')]),
        Expanded(child: TabBarView(controller: _tabs, children: [for (final t in _types) _Browser(key: ValueKey(t), api: widget.api, type: t, session: widget.session)])),
      ]),
    );
  }

  String _d(DateTime d) => '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}';
}

class _Browser extends StatefulWidget {
  final ApiClient api;
  final String type;
  final DeviceSession session;
  const _Browser({super.key, required this.api, required this.type, required this.session});
  @override
  State<_Browser> createState() => _BrowserState();
}

class _BrowserState extends State<_Browser> with AutomaticKeepAliveClientMixin {
  List<PlayerCategory> _cats = const [];
  String? _cat;
  String _q = '';
  PlayerPage? _page;
  String? _error;
  bool _loading = true;
  @override
  bool get wantKeepAlive => true;

  @override
  void initState() { super.initState(); _init(); }

  Future<void> _init() async {
    setState(() { _loading = true; _error = null; });
    try {
      _cats = await widget.api.playerCategories(widget.type);
      _page = await widget.api.playerItems(widget.type, category: _cat, q: _q);
    } on ApiException catch (e) {
      _error = e.reason == 'no_access' ? "Votre accès n'est plus actif." : e.message;
      if (e.reason == 'no_access') widget.session.sync(); // l'état réel est relu : l'écran bascule sur « non activé »
    } finally { if (mounted) setState(() => _loading = false); }
  }

  Future<void> _more() async {
    final p = _page; if (p == null || p.items.length >= p.total) return;
    try {
      final n = await widget.api.playerItems(widget.type, category: _cat, q: _q, page: p.page + 1);
      if (mounted) setState(() => _page = PlayerPage(total: n.total, page: n.page, items: [...p.items, ...n.items]));
    } catch (_) {}
  }

  void _open(PlayerItem it) {
    if (widget.type == 'series') {
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => _SeriesScreen(api: widget.api, id: it.id, title: it.name)));
    } else {
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => IptvPlayerScreen(api: widget.api, type: widget.type == 'live' ? 'live' : 'movie', id: it.id, title: it.name, epg: widget.type == 'live')));
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
        child: Row(children: [
          Expanded(child: TextField(
            decoration: const InputDecoration(hintText: 'Rechercher', prefixIcon: Icon(Icons.search), isDense: true),
            onSubmitted: (v) { _q = v; _init(); },
          )),
          const SizedBox(width: 8),
          DropdownButton<String?>(
            value: _cat, hint: const Text('Catégorie'), underline: const SizedBox.shrink(),
            items: [const DropdownMenuItem<String?>(value: null, child: Text('Toutes')), for (final c in _cats) DropdownMenuItem<String?>(value: c.id, child: SizedBox(width: 140, child: Text(c.name, overflow: TextOverflow.ellipsis)))],
            onChanged: (v) { _cat = v; _init(); },
          ),
        ]),
      ),
      Expanded(child: _body()),
    ]);
  }

  Widget _body() {
    if (_loading) return const Center(child: CircularProgressIndicator());
    if (_error != null) return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [Text(_error!), const SizedBox(height: 8), OutlinedButton(onPressed: _init, child: const Text('Réessayer'))]));
    final p = _page;
    if (p == null || p.items.isEmpty) return const Center(child: Text('Aucun contenu disponible', style: TextStyle(color: AppColors.muted)));
    return ListView.builder(
      itemCount: p.items.length + (p.items.length < p.total ? 1 : 0),
      itemBuilder: (context, i) {
        if (i == p.items.length) { _more(); return const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator())); }
        final it = p.items[i];
        return ListTile(
          leading: SizedBox(width: 44, height: 44, child: it.logo == null ? const Icon(Icons.live_tv_outlined) : Image.network(it.logo!, fit: BoxFit.contain, errorBuilder: (_, _, _) => const Icon(Icons.live_tv_outlined))),
          title: Text(it.name, maxLines: 1, overflow: TextOverflow.ellipsis),
          subtitle: it.rating != null && it.rating!.isNotEmpty && it.rating != '0' ? Text('Note ${it.rating}') : null,
          onTap: () => _open(it),
        );
      },
    );
  }
}

class _SeriesScreen extends StatelessWidget {
  final ApiClient api;
  final String id, title;
  const _SeriesScreen({required this.api, required this.id, required this.title});
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(title)),
        body: FutureBuilder<PlayerSeries>(
          future: api.playerSeries(id),
          builder: (context, s) {
            if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
            if (s.hasError) return Center(child: Text('${s.error}'));
            final d = s.data!;
            if (d.seasons.isEmpty) return const Center(child: Text('Aucun épisode disponible', style: TextStyle(color: AppColors.muted)));
            return ListView(children: [
              if (d.plot != null && d.plot!.isNotEmpty) Padding(padding: const EdgeInsets.all(16), child: Text(d.plot!, style: const TextStyle(color: AppColors.muted))),
              for (final se in d.seasons) ExpansionTile(
                title: Text('Saison ${se.season}'),
                children: [for (final e in se.episodes) ListTile(
                  title: Text('Épisode ${e.episode}${e.title.isEmpty ? '' : ' · ${e.title}'}'),
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => IptvPlayerScreen(api: api, type: 'episode', id: e.id, seriesId: id, title: '$title · S${se.season} E${e.episode}'))),
                )],
              ),
            ]);
          },
        ),
      );
}

/// Lecture : le serveur fournit une URL temporaire (HLS, ou flux direct pour films/épisodes). Le lecteur intégré gère erreurs et reconnexion.
class IptvPlayerScreen extends StatefulWidget {
  final ApiClient api;
  final String type, id, title;
  final String? seriesId;
  final bool epg;
  const IptvPlayerScreen({super.key, required this.api, required this.type, required this.id, required this.title, this.seriesId, this.epg = false});
  @override
  State<IptvPlayerScreen> createState() => _IptvPlayerScreenState();
}

class _IptvPlayerScreenState extends State<IptvPlayerScreen> {
  Future<List<PlayableSource>> _load() async {
    final p = await widget.api.playerPlay(widget.type, widget.id, seriesId: widget.seriesId);
    return [PlayableSource(id: '${widget.type}:${widget.id}', protocol: p.protocol, url: p.url)];
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(widget.title, overflow: TextOverflow.ellipsis)),
        body: ListView(children: [
          AspectRatio(
            aspectRatio: 16 / 9,
            child: LivePlayer(
              load: _load, isLive: widget.type == 'live',
              errorBuilder: (context, e, retry) => Center(child: Padding(padding: const EdgeInsets.all(16), child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text('$e', textAlign: TextAlign.center), const SizedBox(height: 8), OutlinedButton(onPressed: retry, child: const Text('Réessayer'))]))),
            ),
          ),
          if (widget.epg) _Epg(api: widget.api, streamId: widget.id),
        ]),
      );
}

class _Epg extends StatelessWidget {
  final ApiClient api;
  final String streamId;
  const _Epg({required this.api, required this.streamId});
  String _t(DateTime? d) => d == null ? '' : '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';
  @override
  Widget build(BuildContext context) => FutureBuilder<List<EpgProgram>>(
        future: api.playerEpg(streamId),
        builder: (context, s) {
          if (s.connectionState != ConnectionState.done) return const SizedBox.shrink();
          final l = s.data ?? const <EpgProgram>[];
          if (l.isEmpty) return const Padding(padding: EdgeInsets.all(16), child: Text('Programme TV : non disponible', style: TextStyle(color: AppColors.muted)));
          return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Padding(padding: EdgeInsets.fromLTRB(16, 16, 16, 4), child: Text('Programme', style: TextStyle(fontWeight: FontWeight.w700))),
            for (final p in l) ListTile(dense: true, title: Text(p.title), subtitle: Text('${_t(p.start)} – ${_t(p.end)}'), ),
          ]);
        },
      );
}
