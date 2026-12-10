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
import 'live_player.dart'
    show SourceLoader, PlaybackErrorReporter, LoadErrorBuilder;
import '../models/tv.dart';
import 'native_playback_session.dart';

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
  final int maxRetries;

  /// Zapping : chaîne suivante / précédente (touches Page↑/Page↓ ou Chaîne +/− de la télécommande). Null = pas de zapping.
  final VoidCallback? onNext, onPrevious;
  const DesktopLivePlayer({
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
  State<DesktopLivePlayer> createState() => _DesktopLivePlayerState();
}

class _DesktopLivePlayerState extends State<DesktopLivePlayer>
    with WidgetsBindingObserver {
  bool _suspended = false;
  static const _openTimeout = Duration(
    seconds: 40,
  ); // un fournisseur lent (≈2 s par requête relayée) ne doit pas être pris pour une panne
  late final NativePlaybackSession _session = NativePlaybackSession(
    openTimeout: _openTimeout,
  );
  Player? get _player => _session.current is _MediaKitHandle
      ? (_session.current as _MediaKitHandle).player
      : null;
  VideoController? _video;
  StreamSubscription<String>? _errSub;
  final Set<StreamSubscription<dynamic>> _openingSubscriptions = {};
  http.Client? _probeClient;
  List<PlayableSource> _sources = const [];
  late Failover _plan = Failover(0, maxRetries: widget.maxRetries);
  Object? _loadError;
  bool _loading = true, _gaveUp = false;
  Diagnosis? _diagnosis;
  String? _status;
  int _index = 0, _gen = 0;
  bool _disposed = false, _handlingError = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _boot();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _disposed = true;
    _gen++;
    unawaited(_disposeNative());
    super.dispose();
  }

  /// Application en arrière-plan : un direct libère sa connexion au fournisseur (et la limite de connexions de la ligne) puis repart au retour ;
  /// un film se met seulement en pause (la position est conservée).
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      if (_session.current == null || _suspended) return;
      if (widget.isLive) {
        _suspended = true;
        _gen++;
        unawaited(_release());
        if (mounted) {
          setState(() {
            _loading = true;
          });
        }
      } else {
        unawaited(_player?.pause() ?? Future<void>.value());
      }
    } else if (state == AppLifecycleState.resumed && _suspended) {
      _suspended = false;
      if (mounted) _boot();
    }
  }

  Future<void> _release() async {
    final err = _errSub;
    final openingSubscriptions = _openingSubscriptions.toList();
    final probeClient = _probeClient;
    _errSub = null;
    _openingSubscriptions.clear();
    _probeClient = null;
    _video = null;
    // Invalidate and signal native stop before waiting on stream cancellation,
    // so a replaced/disposed channel cannot keep playing during teardown.
    final nativeRelease = _session.release();
    if (err != null) await err.cancel();
    await Future.wait(
      openingSubscriptions.map((subscription) => subscription.cancel()),
    );
    probeClient?.close();
    await nativeRelease;
  }

  Future<void> _disposeNative() async {
    await _release();
    await _session.dispose();
  }

  Future<void> _boot() async {
    if (_disposed) return;
    final gen = ++_gen;
    await _release();
    if (!mounted || gen != _gen) return;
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
      _plan = Failover(s.length, maxRetries: widget.maxRetries);
    } catch (e) {
      if (mounted && gen == _gen) {
        setState(() {
          _loading = false;
          _loadError = e;
        });
      }
      return;
    }
    await _open(0, gen);
  }

  Future<void> _open(int from, int gen) async {
    if (_disposed || !mounted || gen != _gen) return;
    var i = from;
    while (i < _sources.length &&
        !protocolSupported(
          _sources[i].protocol,
          drm: _sources[i].drm,
          platform: defaultTargetPlatform,
        )) {
      widget.onError?.call(
        'unsupported',
        'format non pris en charge (${_sources[i].protocol})',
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

    final p = Player();
    final vc = VideoController(
      p,
    ); // doit exister AVANT l'ouverture : sans lui le moteur ne produit aucune image
    final completer = Completer<bool>();
    var playbackSessionGeneration = -1;
    final sub = p.stream.error.listen((_) {
      if (gen != _gen || !mounted) return;
      if (!completer.isCompleted) {
        completer.complete(false);
      } else if (playbackSessionGeneration == _session.generation) {
        unawaited(_handlePlaybackError(gen));
      }
    });
    final started = p.stream.width.listen((w) {
      if (gen == _gen && (w ?? 0) > 0 && !completer.isCompleted) {
        completer.complete(true);
      }
    });
    final playing = p.stream.playing.listen((v) {
      if (gen == _gen && v && !completer.isCompleted) completer.complete(true);
    });
    _openingSubscriptions.addAll([sub, started, playing]);
    final h = _sources[i]
        .headers; // lecture directe : User-Agent / Referer exigés par le fournisseur
    final nativePlayer = p.platform! as NativePlayer;
    final handle = _MediaKitHandle(
      p,
      openOperation: () async {
        await nativePlayer.open(
          Media(_sources[i].url, httpHeaders: h.isEmpty ? null : h),
          play: widget.autoPlay,
          synchronized: false,
        );
        if (!await completer.future) {
          throw StateError('native player did not become ready');
        }
      },
    );
    playbackSessionGeneration = _session.generation + 1;
    final result = await _session.open(handle);
    final keepErrorSubscription =
        result == NativeOpenResult.opened && mounted && gen == _gen;
    if (keepErrorSubscription) _errSub = sub;
    _openingSubscriptions.removeAll([sub, started, playing]);
    await Future.wait([
      if (!keepErrorSubscription) sub.cancel(),
      started.cancel(),
      playing.cancel(),
    ]);
    if (!mounted || gen != _gen) return;
    if (result != NativeOpenResult.opened) {
      if (result == NativeOpenResult.timedOut) {
        widget.onError?.call(
          'timeout',
          'délai d’ouverture dépassé',
          _sources[i].id,
        );
      } else if (result == NativeOpenResult.failed) {
        widget.onError?.call(
          'playback',
          'ouverture impossible',
          _sources[i].id,
        );
      }
      await _open(i + 1, gen);
      return;
    }
    _video = vc;
    _plan.onSuccess();
    if (mounted && gen == _gen) {
      setState(() {
        _loading = false;
        _status = null;
      });
    }
  }

  Future<void> _handlePlaybackError(int gen) async {
    if (_disposed || _handlingError || !mounted || gen != _gen) return;
    _handlingError = true;
    try {
      final failedIndex = _index;
      final failedSource = failedIndex < _sources.length
          ? _sources[failedIndex]
          : null;
      widget.onError?.call(
        'playback',
        'erreur de lecture',
        _sources[failedIndex].id,
      );
      // Cause rapportée par le relais (refus fournisseur, limite de débit…) : décide s'il faut retenter la même source.
      final cause = await _probe();
      if (_disposed || !mounted || gen != _gen) return;
      final nextGen = ++_gen;
      final action = _plan.onFailure(duringPlayback: true, diagnosis: cause);
      if (mounted && nextGen == _gen) {
        setState(() {
          _loading = true;
          _status = action == FailoverAction.retrySame ? 'Reconnexion…' : null;
        });
      }
      await _release();
      if (!mounted || nextGen != _gen) return;
      switch (action) {
        case FailoverAction.retrySame:
          await Future<void>.delayed(_plan.backoffFor(cause));
          if (!mounted || nextGen != _gen) return;
          try {
            final fresh = await widget.load();
            if (!mounted || nextGen != _gen) return;
            final refreshedIndex = fresh.indexWhere(
              (source) => source.id == failedSource?.id,
            );
            _sources = fresh;
            await _open(refreshedIndex >= 0 ? refreshedIndex : 0, nextGen);
          } catch (error) {
            if (mounted && nextGen == _gen) {
              // Keep authorization errors intact so the existing access gate
              // can distinguish expiry/revocation from a transport failure.
              setState(() {
                _loading = false;
                _loadError = error;
              });
            }
          }
          break;
        case FailoverAction.nextSource:
          await _open(_plan.index, nextGen);
          break;
        case FailoverAction.giveUp:
          await _giveUp(nextGen);
          break;
      }
    } finally {
      _handlingError = false;
    }
  }

  @override
  void didUpdateWidget(covariant DesktopLivePlayer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.load != widget.load ||
        oldWidget.isLive != widget.isLive ||
        oldWidget.autoPlay != widget.autoPlay) {
      unawaited(_boot());
    }
  }

  Future<Diagnosis?> _probe() {
    final s = _index < _sources.length ? _sources[_index] : null;
    if (s == null) return Future.value(null);
    final client = http.Client();
    _probeClient = client;
    return probeDiagnosis(s.url, s.protocol, (uri, h) async {
      final r = await client.get(uri, headers: h);
      return (status: r.statusCode, body: r.body);
    }).whenComplete(() {
      if (identical(_probeClient, client)) _probeClient = null;
      client.close();
    });
  }

  Future<void> _giveUp(int gen) async {
    await _release();
    if (!mounted || gen != _gen) return;
    final d = await _probe();
    if (!mounted || gen != _gen) return;
    if (d != null) {
      widget.onError?.call(
        'diagnostic',
        d.code,
        _index < _sources.length ? _sources[_index].id : null,
      );
    }
    setState(() {
      _loading = false;
      _gaveUp = true;
      _diagnosis = d;
    });
  }

  Widget _box(Widget child) => AspectRatio(
    aspectRatio: 16 / 9,
    child: ColoredBox(
      color: Colors.black,
      child: Center(child: child),
    ),
  );

  Widget _message(String text) => _box(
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
          FilledButton(onPressed: _boot, child: const Text('Réessayer')),
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    if (_loadError != null) {
      final b = widget.errorBuilder;
      return b != null
          ? b(context, _loadError!, _boot)
          : _message('$_loadError');
    }
    if (_gaveUp) {
      return _message(_diagnosis?.message ?? noDiagnosisMessage);
    }
    if (_loading || _video == null) {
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
    final p = _player!;
    void volume(double d) =>
        p.setVolume((p.state.volume + d).clamp(0.0, 100.0));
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
          const SingleActivator(LogicalKeyboardKey.channelUp):
              widget.onPrevious!,
        },
      },
      child: Focus(
        autofocus: true,
        child: AspectRatio(
          aspectRatio: 16 / 9,
          child: Stack(
            fit: StackFit.expand,
            children: [
              Video(controller: _video!),
              Positioned(top: 6, right: 6, child: _Extras(player: p)),
            ],
          ),
        ),
      ),
    );
  }
}

class _MediaKitHandle implements NativePlaybackHandle {
  _MediaKitHandle(this.player, {required this.openOperation});
  final Player player;
  final Future<void> Function() openOperation;
  NativePlayer get nativePlayer => player.platform! as NativePlayer;

  @override
  Future<void> open() => openOperation();

  @override
  Future<void> stop() => nativePlayer.stop(synchronized: false);

  @override
  Future<void> dispose() => player.dispose();
}

/// Informations et réglages du flux en cours : définition quand elle est connue, choix de la piste audio et des sous-titres quand le flux en propose.
/// (Pas de choix manuel de la qualité : le moteur choisit seul la variante HLS ; seule la définition reçue est affichée.)
class _Extras extends StatelessWidget {
  final Player player;
  const _Extras({required this.player});

  static String _name(String? title, String? language, String id, int n) {
    final t = (title ?? '').trim(), l = (language ?? '').trim();
    if (t.isNotEmpty &&
        l.isNotEmpty &&
        !t.toLowerCase().contains(l.toLowerCase())) {
      return '$t ($l)';
    }
    return t.isNotEmpty ? t : (l.isNotEmpty ? l : 'Piste $n');
  }

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<Tracks>(
      stream: player.stream.tracks,
      initialData: player.state.tracks,
      builder: (context, ts) {
        final audio = [
          for (final a in ts.data?.audio ?? const <AudioTrack>[])
            if (a.id != 'auto' && a.id != 'no') a,
        ];
        final subs = [
          for (final s in ts.data?.subtitle ?? const <SubtitleTrack>[])
            if (s.id != 'auto' && s.id != 'no') s,
        ];
        return StreamBuilder<int?>(
          stream: player.stream.height,
          initialData: player.state.height,
          builder: (context, hs) {
            final h = hs.data;
            return Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                if (h != null && h > 0)
                  Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 6,
                      vertical: 2,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.black54,
                      borderRadius: BorderRadius.circular(4),
                    ),
                    child: Text(
                      '${h}p',
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                if (audio.length > 1)
                  PopupMenuButton<AudioTrack>(
                    tooltip: 'Piste audio',
                    icon: const Icon(
                      Icons.audiotrack,
                      color: Colors.white,
                      size: 20,
                    ),
                    onSelected: player.setAudioTrack,
                    itemBuilder: (_) => [
                      for (var i = 0; i < audio.length; i++)
                        PopupMenuItem(
                          value: audio[i],
                          child: Text(
                            _name(
                              audio[i].title,
                              audio[i].language,
                              audio[i].id,
                              i + 1,
                            ),
                          ),
                        ),
                    ],
                  ),
                if (subs.isNotEmpty)
                  PopupMenuButton<SubtitleTrack>(
                    tooltip: 'Sous-titres',
                    icon: const Icon(
                      Icons.subtitles,
                      color: Colors.white,
                      size: 20,
                    ),
                    onSelected: player.setSubtitleTrack,
                    itemBuilder: (_) => [
                      PopupMenuItem(
                        value: SubtitleTrack.no(),
                        child: const Text('Désactivés'),
                      ),
                      for (var i = 0; i < subs.length; i++)
                        PopupMenuItem(
                          value: subs[i],
                          child: Text(
                            _name(
                              subs[i].title,
                              subs[i].language,
                              subs[i].id,
                              i + 1,
                            ),
                          ),
                        ),
                    ],
                  ),
              ],
            );
          },
        );
      },
    );
  }
}
