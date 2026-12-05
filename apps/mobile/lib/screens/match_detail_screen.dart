import 'package:chewie/chewie.dart';
import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:video_player/video_player.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/match_card.dart';
import '../widgets/match_info_tabs.dart';
import '../widgets/standings_view.dart';
import 'login_screen.dart';
import '../config.dart';

class MatchDetailScreen extends StatefulWidget {
  final MatchItem match;
  final ApiClient api;
  const MatchDetailScreen({super.key, required this.match, required this.api});
  @override
  State<MatchDetailScreen> createState() => _MatchDetailScreenState();
}

class _MatchDetailScreenState extends State<MatchDetailScreen> {
  late Future<StreamInfo> _streams = widget.api.streams(widget.match.id);
  late Future<Map<String, dynamic>> _details = widget.api.matchDetails(widget.match.id);

  Widget _tab(Widget Function(Map<String, dynamic>) build) => FutureBuilder<Map<String, dynamic>>(
        future: _details,
        builder: (context, s) {
          if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (s.hasError) {
            return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text('${s.error}'), const SizedBox(height: 8),
              FilledButton(onPressed: () => setState(() => _details = widget.api.matchDetails(widget.match.id)), child: const Text('Réessayer')),
            ]));
          }
          return build(s.data!);
        },
      );

  @override
  Widget build(BuildContext context) {
    final m = widget.match;
    final cid = m.competitionId;
    final tabs = <(String, Widget)>[
      ('Direct', _live(m)),
      ('Résumé', _tab(summaryTab)),
      ('Stats', _tab(statsTab)),
      ('Compos', _tab(lineupsTab)),
      ('Face-à-face', _tab(h2hTab)),
      if (cid != null) ('Classement', StandingsView(api: widget.api, competitionId: cid, highlight: {m.homeName, m.awayName})),
    ];
    return DefaultTabController(
      length: tabs.length,
      child: Scaffold(
        appBar: AppBar(
          title: Text(m.competition),
          bottom: TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: [for (final t in tabs) Tab(text: t.$1)]),
        ),
        body: Column(children: [
          _header(m),
          Expanded(child: TabBarView(children: [for (final t in tabs) t.$2])),
        ]),
      ),
    );
  }

  Widget _header(MatchItem m) => Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
        child: Column(children: [
          Row(children: [
            Expanded(child: Column(children: [
              Crest(name: m.homeName, logoUrl: m.homeLogo, size: 48),
              const SizedBox(height: 6),
              Text(m.homeName, textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w700)),
            ])),
            Text(m.hasScore ? '${m.homeScore} – ${m.awayScore}' : 'vs',
                style: display(m.hasScore ? 44 : 26, color: m.status == MatchStatus.live ? AppColors.accent : AppColors.text)),
            Expanded(child: Column(children: [
              Crest(name: m.awayName, logoUrl: m.awayLogo, size: 48),
              const SizedBox(height: 6),
              Text(m.awayName, textAlign: TextAlign.center, style: const TextStyle(fontWeight: FontWeight.w700)),
            ])),
          ]),
          const SizedBox(height: 6),
          m.status == MatchStatus.live
              ? LiveBadge(detail: liveDetail(m))
              : Text(formatKickoff(m.startsAt), style: const TextStyle(color: AppColors.muted)),
        ]),
      );

  Widget _live(MatchItem m) => ListView(padding: const EdgeInsets.all(16), children: [
        if (m.broadcasts.isNotEmpty)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Row(children: [
                const Icon(Icons.tv, size: 20, color: AppColors.muted),
                const SizedBox(width: 10),
                Expanded(child: Text('Où regarder : ${m.broadcasts.join(', ')}')),
              ]),
            ),
          ),
        const SizedBox(height: 16),
        FutureBuilder<StreamInfo>(
          future: _streams,
          builder: (context, snap) {
            if (snap.connectionState != ConnectionState.done) {
              return const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator()));
            }
            if (snap.hasError) return _error(snap.error);
            final info = snap.data!;
            return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (info.sources.isNotEmpty)
                SourcePlayer(sources: info.sources)
              else
                const _Notice('Aucun flux autorisé pour votre pays ou votre abonnement.'),
              for (final url in info.officialLinks)
                Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: OutlinedButton.icon(
                    icon: const Icon(Icons.open_in_new),
                    label: const Text('Regarder chez le diffuseur officiel'),
                    onPressed: () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
                  ),
                ),
            ]);
          },
        ),
      ]);

  Widget _error(Object? e) {
    final unauthorized = e is ApiException && e.unauthorized;
    return Column(children: [
      _Notice(unauthorized ? 'Connectez-vous pour accéder aux flux.' : '$e'),
      const SizedBox(height: 8),
      if (unauthorized && Config.authEnabled)
        FilledButton(
          onPressed: () async {
            final ok = await Navigator.of(context)
                .push<bool>(MaterialPageRoute(builder: (_) => const LoginScreen()));
            if (ok == true) setState(() => _streams = widget.api.streams(widget.match.id));
          },
          child: const Text('Se connecter'),
        )
      else
        FilledButton(
            onPressed: () => setState(() => _streams = widget.api.streams(widget.match.id)),
            child: const Text('Réessayer')),
    ]);
  }
}

class _Notice extends StatelessWidget {
  final String text;
  const _Notice(this.text);
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: AppColors.surface, border: Border.all(color: AppColors.line), borderRadius: BorderRadius.circular(12)),
        child: Text(text, textAlign: TextAlign.center),
      );
}

/// Lit la première source ; en cas d'échec de lecture, bascule automatiquement sur la suivante.
class SourcePlayer extends StatefulWidget {
  final List<StreamSource> sources;
  const SourcePlayer({super.key, required this.sources});
  @override
  State<SourcePlayer> createState() => _SourcePlayerState();
}

class _SourcePlayerState extends State<SourcePlayer> {
  VideoPlayerController? _video;
  ChewieController? _chewie;
  int _index = 0;
  bool _failedAll = false;

  @override
  void initState() {
    super.initState();
    _start();
  }

  Future<void> _start() async {
    while (_index < widget.sources.length) {
      final s = widget.sources[_index];
      // DRM : non pris en charge dans cette version. On passe à la source suivante sans contournement.
      if (s.drm == null) {
        final c = VideoPlayerController.networkUrl(Uri.parse(s.url));
        try {
          await c.initialize();
          _video = c;
          _chewie = ChewieController(videoPlayerController: c, autoPlay: true, aspectRatio: c.value.aspectRatio);
          if (mounted) setState(() {});
          return;
        } catch (_) {
          await c.dispose();
        }
      }
      _index++;
    }
    if (mounted) setState(() => _failedAll = true);
  }

  @override
  void dispose() {
    _chewie?.dispose();
    _video?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_failedAll) return const _Notice('Aucune source lisible pour le moment.');
    if (_chewie == null) {
      return const AspectRatio(aspectRatio: 16 / 9, child: Center(child: CircularProgressIndicator()));
    }
    return AspectRatio(aspectRatio: _video!.value.aspectRatio, child: Chewie(controller: _chewie!));
  }
}
