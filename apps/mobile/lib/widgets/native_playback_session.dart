import 'dart:async';

/// Minimal lifecycle contract implemented by the native media_kit adapter.
/// Kept separate from the widget so races can be exercised with a fake player.
abstract interface class NativePlaybackHandle {
  Future<void> open();
  Future<void> stop();
  Future<void> dispose();
}

enum NativeOpenResult { opened, failed, timedOut, superseded }

/// Owns a single native playback attempt. Every replacement invalidates the
/// previous attempt synchronously; cleanup requests stop, waits briefly for
/// any pending native open to settle, then disposes the handle.
class NativePlaybackSession {
  NativePlaybackSession({
    this.openTimeout = const Duration(seconds: 40),
    this.stopTimeout = const Duration(seconds: 3),
    this.openDrainTimeout = const Duration(seconds: 3),
    this.disposeTimeout = const Duration(seconds: 5),
  });

  final Duration openTimeout;
  final Duration stopTimeout;
  final Duration openDrainTimeout;
  final Duration disposeTimeout;
  int _generation = 0;
  NativePlaybackHandle? _current;
  NativePlaybackHandle? _openingHandle;
  Future<void>? _openingOperation;
  final Expando<Future<void>> _disposals = Expando<Future<void>>(
    'native playback cleanup',
  );
  bool _disposed = false;

  int get generation => _generation;
  NativePlaybackHandle? get current => _current;

  Future<NativeOpenResult> open(NativePlaybackHandle handle) async {
    if (_disposed) {
      await _disposeHandle(handle);
      return NativeOpenResult.superseded;
    }
    final generation = ++_generation;
    final previous = _current;
    final previousOpening = _openingHandle;
    final previousOperation = _openingOperation;
    _openingHandle = handle;
    _openingOperation = null;
    _current = null;
    if (previous != null) unawaited(_disposeHandle(previous));
    if (previousOpening != null) {
      unawaited(
        _disposeHandle(previousOpening, pendingOpen: previousOperation),
      );
    }

    Future<void> opening;
    try {
      opening = handle.open();
      _openingOperation = opening;
    } catch (_) {
      if (identical(_openingHandle, handle)) {
        _openingHandle = null;
        _openingOperation = null;
      }
      unawaited(_disposeHandle(handle));
      return NativeOpenResult.failed;
    }
    try {
      await opening.timeout(openTimeout);
    } on TimeoutException {
      if (_generation == generation) _generation++;
      if (identical(_openingHandle, handle)) {
        _openingHandle = null;
        _openingOperation = null;
      }
      unawaited(_disposeAfterOpen(handle, opening));
      return NativeOpenResult.timedOut;
    } catch (_) {
      if (identical(_openingHandle, handle)) {
        _openingHandle = null;
        _openingOperation = null;
      }
      unawaited(_disposeHandle(handle));
      return NativeOpenResult.failed;
    }

    if (identical(_openingHandle, handle)) {
      _openingHandle = null;
      _openingOperation = null;
    }
    if (_disposed || generation != _generation) {
      await _disposeHandle(handle);
      return NativeOpenResult.superseded;
    }
    _current = handle;
    return NativeOpenResult.opened;
  }

  /// Invalidates pending opens before beginning native teardown.
  Future<void> release() async {
    ++_generation;
    final current = _current;
    final opening = _openingHandle;
    final openingOperation = _openingOperation;
    _current = null;
    _openingHandle = null;
    _openingOperation = null;
    await Future.wait([
      if (current != null) _disposeHandle(current),
      if (opening != null && !identical(opening, current))
        _disposeHandle(opening, pendingOpen: openingOperation),
    ]);
  }

  Future<void> dispose() async {
    _disposed = true;
    await release();
  }

  Future<void> _disposeAfterOpen(
    NativePlaybackHandle handle,
    Future<void> opening,
  ) async {
    // Stop without waiting on media_kit's normal operation lock, then give the
    // open future time to leave its native operation before disposing Player.
    await _disposeHandle(handle, pendingOpen: opening);
    // Keep the timed-out future observed. If the backend completes late, its
    // result is deliberately ignored and can never become the current handle.
    unawaited(
      opening.then<void>((_) {}, onError: (Object _, StackTrace _) {}),
    );
  }

  Future<void> _disposeHandle(
    NativePlaybackHandle handle, {
    Future<void>? pendingOpen,
  }) async {
    final existing = _disposals[handle];
    if (existing != null) return existing;
    final disposal = _stopDrainAndDispose(handle, pendingOpen);
    _disposals[handle] = disposal;
    return disposal;
  }

  Future<void> _stopDrainAndDispose(
    NativePlaybackHandle handle,
    Future<void>? pendingOpen,
  ) async {
    try {
      await handle.stop().timeout(stopTimeout);
    } catch (_) {}
    if (pendingOpen != null) {
      try {
        await pendingOpen.timeout(openDrainTimeout);
      } catch (_) {}
    }
    // media_kit does not expose a cancellation token for open. If it does not
    // settle during this grace period, dispose is the bounded best-effort
    // fallback. The generation was invalidated first, so late completions
    // cannot become active or reach the widget.
    try {
      await handle.dispose().timeout(disposeTimeout);
    } catch (_) {}
  }
}
