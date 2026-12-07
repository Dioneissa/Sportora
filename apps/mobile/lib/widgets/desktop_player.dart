import 'dart:async';
import 'package:flutter/foundation.dart' show defaultTargetPlatform, TargetPlatform;
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:media_kit/media_kit.dart';
import 'package:media_kit_video/media_kit_video.dart';
import '../services/failover.dart';
import '../theme.dart';
import 'live_player.dart' show SourceLoader, PlaybackErrorReporter, LoadErrorBuilder;
import '../models/tv.dart';

/// À appeler au démarrage : prépare le moteur de lecture des ordinateurs.
void initDesktopPlayer() { if (defaultTargetPlatform == TargetPlatform.windows) MediaKit.ensureInitialized(); }

/// Lecteur Windows (video_player n'y existe pas) : même contrat que LivePlayer — première source lisible, bascule sur la
/// suivante en cas d'échec, message clair si le fournisseur refuse, jamais d'écran bloqué.
class DesktopLivePlayer extends StatefulWidget {
  final SourceLoader load;
  final PlaybackErrorReporter? onError;
  final LoadErrorBuilder? errorBuilder;
  final bool isLive;
  final bool autoPlay;
  const DesktopLivePlayer({super.key, required this.load, this.onError, this.errorBuilder, this.isLive = true, this.autoPlay = true});
  @override
  State<DesktopLivePlayer> createState() => _DesktopLivePlayerState();
}

class _DesktopLivePlayerState extends State<DesktopLivePlayer> {
  static const _openTimeout = Duration(seconds: 40); // un fournisseur lent (≈2 s par requête relayée) ne doit pas être pris pour une panne
  Player? _player;
  VideoController? _video;
  StreamSubscription<String>? _errSub;
  List<PlayableSource> _sources = const [];
  Object? _loadError;
  bool _loading = true, _gaveUp = false;
  String? _refusal, _status;
  int _index = 0, _gen = 0;

  @override
  void initState() { super.initState(); _boot(); }

  @override
  void dispose() { _gen++; _release(); super.dispose(); }

  void _release() {
    _errSub?.cancel(); _errSub = null;
    _player?.dispose(); _player = null; _video = null;
  }

  Future<void> _boot() async {
    final gen = ++_gen;
    _release();
    setState(() { _loading = true; _loadError = null; _gaveUp = false; _refusal = null; _status = null; });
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
    while (i < _sources.length && !protocolSupported(_sources[i].protocol, drm: _sources[i].drm, platform: TargetPlatform.windows)) {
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
    await p.open(Media(_sources[i].url), play: widget.autoPlay);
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

  Future<String?> _probeRefusal() async {
    try {
      final s = _index < _sources.length ? _sources[_index] : null;
      if (s == null || s.protocol != 'hls') return null;
      final r = await http.get(Uri.parse(s.url)).timeout(const Duration(seconds: 8));
      return RegExp(r'^provider_refused:(\d{3})$').firstMatch(r.body.trim())?.group(1);
    } catch (_) { return null; }
  }

  Future<void> _giveUp(int gen) async {
    _release();
    final refusal = await _probeRefusal();
    if (mounted && gen == _gen) setState(() { _loading = false; _gaveUp = true; _refusal = refusal; });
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
      return _message(_refusal != null
          ? 'Le fournisseur IPTV refuse la lecture de cette ligne (HTTP $_refusal). Contactez votre revendeur ; le reste de l’application fonctionne normalement.'
          : 'Aucune source lisible pour le moment. Le reste de l’application fonctionne normalement.');
    }
    if (_loading || _video == null) {
      return _box(Column(mainAxisSize: MainAxisSize.min, children: [
        const CircularProgressIndicator(),
        if (_status != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_status!, style: const TextStyle(color: AppColors.muted, fontSize: 12))),
      ]));
    }
    return AspectRatio(aspectRatio: 16 / 9, child: Video(controller: _video!));
  }
}
