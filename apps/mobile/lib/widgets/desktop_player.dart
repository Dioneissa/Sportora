import 'dart:async';
import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';
import '../services/diagnosis.dart';
import '../services/failover.dart';
import '../theme.dart';
import 'live_player.dart' show SourceLoader, PlaybackErrorReporter, LoadErrorBuilder;
import '../models/tv.dart';

/// À appeler au démarrage : prépare le moteur de lecture des ordinateurs.
void initDesktopPlayer() => MediaKit.ensureInitialized();

/// Lecteur Windows (video_player n'y existe pas) : même contrat que LivePlayer — première source lisible, bascule sur la
/// suivante en cas d'échec, message clair si le fournisseur refuse, jamais d'écran bloqué.
class DesktopLivePlayer extends StatefulWidget {
  final SourceLoader load;
  final PlaybackErrorReporter? onError;
  final LoadErrorBuilder? errorBuilder;
  final bool isLive;
  final bool autoPlay;
  /// Zapping : chaîne suivante / précédente (touches Page↑/Page↓ ou Chaîne +/− de la télécommande). Null = pas de zapping.
  final VoidCallback? onNext, onPrevious;
  const DesktopLivePlayer({super.key, required this.load, this.onError, this.errorBuilder, this.isLive = true, this.autoPlay = true, this.onNext, this.onPrevious});
  @override
  State<DesktopLivePlayer> createState() => _DesktopLivePlayerState();
}

class _DesktopLivePlayerState extends State<DesktopLivePlayer> with WidgetsBindingObserver {
  bool _suspended = false;
  static const _openTimeout = Duration(seconds: 40); // un fournisseur lent (≈2 s par requête relayée) ne doit pas être pris pour une panne
  Player? _player;
  VideoController? _video;
  StreamSubscription<String>? _errSub;
  List<PlayableSource> _sources = const [];
  Object? _loadError;
  bool _loading = true, _gaveUp = false;
  Diagnosis? _diagnosis;
  String? _status;
  int _index = 0, _gen = 0;

  @override
  void initState() { super.initState(); WidgetsBinding.instance.addObserver(this); _boot(); }

  @override
  void dispose() { WidgetsBinding.instance.removeObserver(this); _gen++; _release(); super.dispose(); }

  /// Application en arrière-plan : un direct libère sa connexion au fournisseur (et la limite de connexions de la ligne) puis repart au retour ;
  /// un film se met seulement en pause (la position est conservée).
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      if (_player == null || _suspended) return;
      if (widget.isLive) { _suspended = true; _gen++; _release(); if (mounted) setState(() { _loading = true; }); } else { _player?.pause(); }
    } else if (state == AppLifecycleState.resumed && _suspended) {
      _suspended = false;
      if (mounted) _boot();
    }
  }

  void _release() {
    _errSub?.cancel(); _errSub = null;
    _player?.dispose(); _player = null; _video = null;
  }

  Future<void> _boot() async {
    final gen = ++_gen;
    _release();
    setState(() { _loading = true; _loadError = null; _gaveUp = false; _diagnosis = null; _status = null; });
    try {
      final s = await widget.load();
      if (!mounted || gen != _gen) return;
      _sources = s;
    } catch (e) {
      if (mounted && gen == _gen) setState(() { _loading = false; _loadError = e; });
      return;
    }
    await _open(0, gen);
  }

  Future<void> _open(int from, int gen) async {
    var i = from;
    while (i < _sources.length && !protocolSupported(_sources[i].protocol, drm: _sources[i].drm, platform: defaultTargetPlatform)) {
      widget.onError?.call('unsupported', 'format non pris en charge (${_sources[i].protocol})', _sources[i].id);
      i++;
    }
    if (i >= _sources.length) { await _giveUp(gen); return; }
    _index = i;
    _release();
    if (!mounted || gen != _gen) return;
    setState(() { _loading = true; _status = _sources.length > 1 ? 'Source ${i + 1}/${_sources.length}…' : null; });

    final p = Player();
    final vc = VideoController(p); // doit exister AVANT l'ouverture : sans lui le moteur ne produit aucune image
    final completer = Completer<bool>();
    final sub = p.stream.error.listen((e) { if (!completer.isCompleted) completer.complete(false); widget.onError?.call('playback', e, _sources[i].id); });
    final started = p.stream.width.listen((w) { if ((w ?? 0) > 0 && !completer.isCompleted) completer.complete(true); });
    final playing = p.stream.playing.listen((v) { if (v && !completer.isCompleted) completer.complete(true); });
    final h = _sources[i].headers; // lecture directe : User-Agent / Referer exigés par le fournisseur
    await p.open(Media(_sources[i].url, httpHeaders: h.isEmpty ? null : h), play: widget.autoPlay);
    final ok = await completer.future.timeout(_openTimeout, onTimeout: () => false);
    await started.cancel(); await playing.cancel();
    if (!mounted || gen != _gen) { await sub.cancel(); await p.dispose(); return; }
    if (!ok) {
      await sub.cancel(); await p.dispose();
      widget.onError?.call('open', 'ouverture impossible', _sources[i].id);
      await _open(i + 1, gen);
      return;
    }
    _player = p;
    _video = vc;
    _errSub = p.stream.error.listen((_) { if (mounted && gen == _gen) unawaited(_open(_index + 1, gen)); });
    await sub.cancel();
    setState(() { _loading = false; _status = null; });
  }

  Future<Diagnosis?> _probe() {
    final s = _index < _sources.length ? _sources[_index] : null;
    if (s == null) return Future.value(null);
    return probeDiagnosis(s.url, s.protocol, (uri, h) async { final r = await http.get(uri, headers: h); return (status: r.statusCode, body: r.body); });
  }

  Future<void> _giveUp(int gen) async {
    _release();
    final d = await _probe();
    if (d != null) widget.onError?.call('diagnostic', d.code, _index < _sources.length ? _sources[_index].id : null);
    if (mounted && gen == _gen) setState(() { _loading = false; _gaveUp = true; _diagnosis = d; });
  }

  Widget _box(Widget child) => AspectRatio(aspectRatio: 16 / 9, child: ColoredBox(color: Colors.black, child: Center(child: child)));

  Widget _message(String text) => _box(Padding(
        padding: const EdgeInsets.all(16),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const Icon(Icons.signal_wifi_connected_no_internet_4, color: AppColors.muted),
          const SizedBox(height: 8),
          Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 10),
          FilledButton(onPressed: _boot, child: const Text('Réessayer')),
        ]),
      ));

  @override
  Widget build(BuildContext context) {
    if (_loadError != null) {
      final b = widget.errorBuilder;
      return b != null ? b(context, _loadError!, _boot) : _message('$_loadError');
    }
    if (_gaveUp) {
      return _message(_diagnosis?.message ?? noDiagnosisMessage);
    }
    if (_loading || _video == null) {
      return _box(Column(mainAxisSize: MainAxisSize.min, children: [
        const CircularProgressIndicator(),
        if (_status != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_status!, style: const TextStyle(color: AppColors.muted, fontSize: 12))),
      ]));
    }
    final p = _player!;
    void volume(double d) => p.setVolume((p.state.volume + d).clamp(0.0, 100.0));
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.select): p.playOrPause,
        const SingleActivator(LogicalKeyboardKey.enter): p.playOrPause,
        const SingleActivator(LogicalKeyboardKey.space): p.playOrPause,
        const SingleActivator(LogicalKeyboardKey.arrowUp): () => volume(10),
        const SingleActivator(LogicalKeyboardKey.arrowDown): () => volume(-10),
        if (widget.onNext != null) ...{
          const SingleActivator(LogicalKeyboardKey.pageDown): widget.onNext!,
          const SingleActivator(LogicalKeyboardKey.channelDown): widget.onNext!,
        },
        if (widget.onPrevious != null) ...{
          const SingleActivator(LogicalKeyboardKey.pageUp): widget.onPrevious!,
          const SingleActivator(LogicalKeyboardKey.channelUp): widget.onPrevious!,
        },
      },
      child: Focus(
        autofocus: true,
        child: AspectRatio(
          aspectRatio: 16 / 9,
          child: Stack(fit: StackFit.expand, children: [
            Video(controller: _video!),
            Positioned(top: 6, right: 6, child: _Extras(player: p)),
          ]),
        ),
      ),
    );
  }
}

/// Informations et réglages du flux en cours : définition quand elle est connue, choix de la piste audio et des sous-titres quand le flux en propose.
/// (Pas de choix manuel de la qualité : le moteur choisit seul la variante HLS ; seule la définition reçue est affichée.)
class _Extras extends StatelessWidget {
  final Player player;
  const _Extras({required this.player});

  static String _name(String? title, String? language, String id, int n) {
    final t = (title ?? '').trim(), l = (language ?? '').trim();
    if (t.isNotEmpty && l.isNotEmpty && !t.toLowerCase().contains(l.toLowerCase())) return '$t ($l)';
    return t.isNotEmpty ? t : (l.isNotEmpty ? l : 'Piste $n');
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<Tracks>(
      stream: player.stream.tracks, initialData: player.state.tracks,
      builder: (context, ts) {
        final audio = [for (final a in ts.data?.audio ?? const <AudioTrack>[]) if (a.id != 'auto' && a.id != 'no') a];
        final subs = [for (final s in ts.data?.subtitle ?? const <SubtitleTrack>[]) if (s.id != 'auto' && s.id != 'no') s];
        return StreamBuilder<int?>(
          stream: player.stream.height, initialData: player.state.height,
          builder: (context, hs) {
            final h = hs.data;
            return Row(mainAxisSize: MainAxisSize.min, children: [
              if (h != null && h > 0) Container(
                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(4)),
                child: Text('${h}p', style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700)),
              ),
              if (audio.length > 1) PopupMenuButton<AudioTrack>(
                tooltip: 'Piste audio', icon: const Icon(Icons.audiotrack, color: Colors.white, size: 20),
                onSelected: player.setAudioTrack,
                itemBuilder: (_) => [for (var i = 0; i < audio.length; i++) PopupMenuItem(value: audio[i], child: Text(_name(audio[i].title, audio[i].language, audio[i].id, i + 1)))],
              ),
              if (subs.isNotEmpty) PopupMenuButton<SubtitleTrack>(
                tooltip: 'Sous-titres', icon: const Icon(Icons.subtitles, color: Colors.white, size: 20),
                onSelected: player.setSubtitleTrack,
                itemBuilder: (_) => [
                  PopupMenuItem(value: SubtitleTrack.no(), child: const Text('Désactivés')),
                  for (var i = 0; i < subs.length; i++) PopupMenuItem(value: subs[i], child: Text(_name(subs[i].title, subs[i].language, subs[i].id, i + 1))),
                ],
              ),
            ]);
          },
        );
      },
    );
  }
}
