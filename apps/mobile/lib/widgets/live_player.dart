import 'dart:async';
import 'package:chewie/chewie.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:video_player/video_player.dart';
import '../models/tv.dart';
import '../services/diagnosis.dart';
import '../services/failover.dart';
import '../theme.dart';
import 'desktop_player_stub.dart' if (dart.library.io) 'desktop_player.dart';

typedef SourceLoader = Future<List<PlayableSource>> Function();
typedef PlaybackErrorReporter =
    void Function(String code, String message, String? sourceId);
typedef LoadErrorBuilder =
    Widget Function(BuildContext context, Object error, VoidCallback retry);

/// Lecteur intégré : lit la première source lisible, bascule automatiquement sur la suivante en cas d'échec, se reconnecte
/// après une coupure (en redemandant des sources fraîches), et ne bloque jamais l'écran quand un flux est indisponible.
/// Plein écran, volume et lecture/pause : contrôles Chewie ; télécommande : OK = pause, ↑/↓ = volume, PageUp/PageDown = source.
class LivePlayer extends StatefulWidget {
  final SourceLoader load;
  final PlaybackErrorReporter? onError;
  final LoadErrorBuilder? errorBuilder;
  final bool isLive;
  final bool autoPlay;
  final int maxRetries;

  /// Zapping : chaîne suivante / précédente (null = pas de zapping, ex. un film).
  final VoidCallback? onNext, onPrevious;
  const LivePlayer({
    super.key,
    required this.load,
    this.onError,
    this.errorBuilder,
    this.isLive = true,
    this.autoPlay = true,
    this.maxRetries = 2,
    this.onNext,
    this.onPrevious,
  });
  @override
  State<LivePlayer> createState() => _LivePlayerState();
  static bool get _desktop =>
      !kIsWeb; // media_kit (libmpv) sur toutes les plateformes natives ; le web garde video_player (hls.js)
}

class _LivePlayerState extends State<LivePlayer> {
  static const _openTimeout = Duration(
    seconds: 40,
  ); // un fournisseur lent (≈2 s par requête relayée) ne doit pas être pris pour une panne
  static const _stallLimit = Duration(seconds: 15);

  List<PlayableSource> _sources = const [];
  Failover _plan = Failover(0);
  VideoPlayerController? _video;
  ChewieController? _chewie;
  Object? _loadError;
  bool _loading = true, _gaveUp = false;
  Diagnosis?
  _diagnosis; // cause de l'échec rapportée par le relais (HTTP du fournisseur, DNS, délai…)
  String? _status;
  int _index = 0;
  int _gen =
      0; // invalide les opérations asynchrones d'une session de lecture abandonnée
  bool _handling = false;
  Timer? _stallTimer;
  DateTime? _bufferingSince;

  @override
  void initState() {
    super.initState();
    if (!LivePlayer._desktop) _boot();
  }

  @override
  void dispose() {
    _gen++;
    _stallTimer?.cancel();
    _chewie?.dispose();
    _video?.dispose();
    super.dispose();
  }

  void _report(String code, String message, String? sourceId) =>
      widget.onError?.call(code, message, sourceId);

  Future<void> _boot({int startAt = 0}) async {
    final gen = ++_gen;
    await _release();
    if (!mounted) return;
    setState(() {
      _loading = true;
      _loadError = null;
      _gaveUp = false;
      _diagnosis = null;
      _status = null;
    });
    try {
      final s = await widget.load();
      if (!mounted || gen != _gen) return;
      _sources = s;
    } catch (e) {
      if (mounted && gen == _gen) {
        setState(() {
          _loading = false;
          _loadError = e;
        });
      }
      return;
    }
    _plan = Failover(_sources.length, maxRetries: widget.maxRetries);
    await _open(startAt, gen);
  }

  Future<void> _release() async {
    _stallTimer?.cancel();
    _stallTimer = null;
    _bufferingSince = null;
    final c = _chewie, v = _video;
    _chewie = null;
    _video = null;
    c?.dispose();
    v?.removeListener(_onTick);
    await v?.dispose();
  }

  Future<void> _open(int from, int gen) async {
    var i = from;
    // Les sources que la plateforme ne sait pas lire (DASH hors Android, DRM…) sont écartées sans attente.
    while (i < _sources.length &&
        !protocolSupported(_sources[i].protocol, drm: _sources[i].drm)) {
      _report(
        'unsupported',
        'format non pris en charge sur cette plateforme (${_sources[i].protocol})',
        _sources[i].id,
      );
      i++;
    }
    if (i >= _sources.length) {
      await _giveUp(gen);
      return;
    }
    _index = i;
    _plan.select(i);
    await _release();
    if (!mounted || gen != _gen) return;
    setState(() {
      _loading = true;
      _status = _sources.length > 1
          ? 'Source ${i + 1}/${_sources.length}…'
          : null;
    });

    final s = _sources[i];
    final c = VideoPlayerController.networkUrl(
      Uri.parse(s.url),
      formatHint: s.protocol == 'dash'
          ? VideoFormat.dash
          : s.protocol == 'progressive'
          ? VideoFormat.other
          : VideoFormat.hls,
    );
    try {
      await c.initialize().timeout(_openTimeout);
    } catch (e) {
      await c.dispose();
      if (!mounted || gen != _gen) return;
      await _failure(
        gen,
        'open',
        'ouverture impossible : ${_short(e)}',
        duringPlayback: false,
      );
      return;
    }
    if (!mounted || gen != _gen) {
      await c.dispose();
      return;
    }
    _video = c;
    c.addListener(_onTick);
    _chewie = ChewieController(
      videoPlayerController: c,
      autoPlay: widget.autoPlay,
      isLive: widget.isLive,
      allowFullScreen: true,
      allowMuting: true,
      aspectRatio: c.value.aspectRatio > 0 ? c.value.aspectRatio : 16 / 9,
      errorBuilder: (context, msg) => const Center(
        child: Text(
          'Lecture interrompue',
          style: TextStyle(color: AppColors.muted),
        ),
      ),
    );
    _plan.onSuccess();
    _stallTimer = Timer.periodic(
      const Duration(seconds: 3),
      (_) => _checkStall(gen),
    );
    setState(() {
      _loading = false;
      _status = null;
    });
  }

  void _onTick() {
    final v = _video;
    if (v == null || _handling) return;
    if (v.value.hasError) {
      unawaited(
        _failure(
          _gen,
          'playback',
          'erreur de lecture : ${v.value.errorDescription ?? 'inconnue'}',
          duringPlayback: true,
        ),
      );
      return;
    }
    if (v.value.isBuffering) {
      _bufferingSince ??= DateTime.now();
    } else {
      _bufferingSince = null;
    }
  }

  void _checkStall(int gen) {
    if (gen != _gen || _handling) return;
    final since = _bufferingSince;
    if (since != null && DateTime.now().difference(since) > _stallLimit) {
      unawaited(
        _failure(
          gen,
          'stall',
          'flux bloqué (mise en mémoire tampon trop longue)',
          duringPlayback: true,
        ),
      );
    }
  }

  String _short(Object e) {
    final t = e.toString();
    return t.length > 120 ? t.substring(0, 120) : t;
  }

  Future<void> _failure(
    int gen,
    String code,
    String message, {
    required bool duringPlayback,
  }) async {
    if (_handling || gen != _gen || !mounted) return;
    _handling = true;
    try {
      final failed = _index < _sources.length ? _sources[_index] : null;
      _report(code, message, failed?.id);
      final cause = duringPlayback ? await _probe() : null;   // cause rapportée par le relais : un refus définitif n'est pas retenté
      if (!mounted || gen != _gen) return;
      switch (_plan.onFailure(duringPlayback: duringPlayback, diagnosis: cause)) {
        case FailoverAction.retrySame:
          setState(() {
            _loading = true;
            _status = 'Reconnexion…';
          });
          await _release();
          await Future<void>.delayed(_plan.backoffFor(cause));
          if (!mounted || gen != _gen) return;
          var at = _index;
          try {
            // sources fraîches : le jeton de lecture a pu expirer ; un refus (droits retirés) s'affiche tel quel
            final fresh = await widget.load();
            if (!mounted || gen != _gen) return;
            final k = fresh.indexWhere((x) => x.id == failed?.id);
            _sources = fresh;
            at = k >= 0 ? k : 0;
          } catch (e) {
            if (mounted && gen == _gen) {
              setState(() {
                _loading = false;
                _loadError = e;
              });
            }
            return;
          }
          _handling = false;
          await _open(at, gen);
        case FailoverAction.nextSource:
          _handling = false;
          await _open(_plan.index, gen);
        case FailoverAction.giveUp:
          await _giveUp(gen);
      }
    } finally {
      _handling = false;
    }
  }

  /// Demande au relais pourquoi la lecture échoue : il indique seulement le code du fournisseur, jamais d'identifiants.
  Future<Diagnosis?> _probe() {
    final s = _index < _sources.length ? _sources[_index] : null;
    if (s == null) return Future.value(null);
    return probeDiagnosis(s.url, s.protocol, (uri, h) async {
      final r = await http.get(uri, headers: h);
      return (status: r.statusCode, body: r.body);
    });
  }

  Future<void> _giveUp(int gen) async {
    await _release();
    final d = await _probe();
    if (d != null) {
      _report(
        'diagnostic',
        d.code,
        _index < _sources.length ? _sources[_index].id : null,
      );
    }
    if (mounted && gen == _gen) {
      setState(() {
        _loading = false;
        _gaveUp = true;
        _diagnosis = d;
      });
    }
  }

  void _switchTo(int i) {
    _gen++;
    final gen = _gen;
    _handling = false;
    unawaited(_open(i, gen));
  }

  Widget _box(Widget child) => AspectRatio(
    aspectRatio: 16 / 9,
    child: ColoredBox(
      color: Colors.black,
      child: Center(child: child),
    ),
  );

  @override
  Widget build(BuildContext context) {
    if (LivePlayer._desktop) {
      return DesktopLivePlayer(
        load: widget.load,
        onError: widget.onError,
        errorBuilder: widget.errorBuilder,
        isLive: widget.isLive,
        autoPlay: widget.autoPlay,
        maxRetries: widget.maxRetries,
        onNext: widget.onNext,
        onPrevious: widget.onPrevious,
      );
    }
    if (_loadError != null) {
      final b = widget.errorBuilder;
      return b != null
          ? b(context, _loadError!, _boot)
          : _message('$_loadError', _boot);
    }
    if (_gaveUp) {
      return _message(_diagnosis?.message ?? noDiagnosisMessage, _boot);
    }
    if (_loading || _chewie == null) {
      return _box(
        Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const CircularProgressIndicator(),
            if (_status != null)
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: Text(
                  _status!,
                  style: const TextStyle(color: AppColors.muted, fontSize: 12),
                ),
              ),
          ],
        ),
      );
    }
    final multi = _sources.length > 1;
    return CallbackShortcuts(
      bindings: {
        const SingleActivator(LogicalKeyboardKey.select): _togglePlay,
        const SingleActivator(LogicalKeyboardKey.enter): _togglePlay,
        const SingleActivator(LogicalKeyboardKey.space): _togglePlay,
        const SingleActivator(LogicalKeyboardKey.arrowUp): () => _volume(0.1),
        const SingleActivator(LogicalKeyboardKey.arrowDown): () =>
            _volume(-0.1),
        const SingleActivator(LogicalKeyboardKey.pageDown): () {
          if (_index + 1 < _sources.length) _switchTo(_index + 1);
        },
        const SingleActivator(LogicalKeyboardKey.pageUp): () {
          if (_index > 0) _switchTo(_index - 1);
        },
        // Touches « Chaîne + / − » : zapping (les touches Page restent réservées au changement de source sur le web).
        if (widget.onNext != null)
          const SingleActivator(LogicalKeyboardKey.channelDown): widget.onNext!,
        if (widget.onPrevious != null)
          const SingleActivator(LogicalKeyboardKey.channelUp):
              widget.onPrevious!,
      },
      child: Focus(
        autofocus: true,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            AspectRatio(
              aspectRatio: _video!.value.aspectRatio > 0
                  ? _video!.value.aspectRatio
                  : 16 / 9,
              child: Chewie(controller: _chewie!),
            ),
            if (multi)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Row(
                  children: [
                    const Icon(
                      Icons.swap_horiz,
                      size: 18,
                      color: AppColors.muted,
                    ),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        'Source ${_index + 1} sur ${_sources.length}${_sources[_index].label != null ? ' · ${_sources[_index].label}' : ''}',
                        style: const TextStyle(
                          color: AppColors.muted,
                          fontSize: 12,
                        ),
                      ),
                    ),
                    PopupMenuButton<int>(
                      tooltip: 'Changer de source',
                      icon: const Icon(Icons.more_horiz),
                      onSelected: _switchTo,
                      itemBuilder: (_) => [
                        for (var i = 0; i < _sources.length; i++)
                          PopupMenuItem(
                            value: i,
                            child: Text(
                              'Source ${i + 1}${_sources[i].label != null ? ' · ${_sources[i].label}' : ''}${i == _index ? '  ✓' : ''}',
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  void _togglePlay() {
    final v = _video;
    if (v == null) return;
    v.value.isPlaying ? v.pause() : v.play();
  }

  void _volume(double d) {
    final v = _video;
    if (v == null) return;
    v.setVolume((v.value.volume + d).clamp(0.0, 1.0));
  }

  Widget _message(String text, VoidCallback retry) => _box(
    Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const Icon(
            Icons.signal_wifi_connected_no_internet_4,
            color: AppColors.muted,
          ),
          const SizedBox(height: 8),
          Text(
            text,
            textAlign: TextAlign.center,
            style: const TextStyle(color: AppColors.muted),
          ),
          const SizedBox(height: 10),
          FilledButton(onPressed: retry, child: const Text('Réessayer')),
        ],
      ),
    ),
  );
}
