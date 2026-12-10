import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:sportora/services/failover.dart';
import 'package:sportora/widgets/native_playback_session.dart';

class _FakeHandle implements NativePlaybackHandle {
  _FakeHandle({
    this.openGate,
    this.failOpen = false,
    this.stopCompletesOpen = false,
  });

  final Completer<void>? openGate;
  final bool failOpen;
  final bool stopCompletesOpen;
  int opens = 0, stops = 0, disposals = 0;
  bool openFinished = false, disposedBeforeOpenFinished = false;

  @override
  Future<void> open() async {
    opens++;
    if (failOpen) throw StateError('synthetic open failure');
    await openGate?.future;
    openFinished = true;
  }

  @override
  Future<void> stop() async {
    stops++;
    if (stopCompletesOpen && openGate != null && !openGate!.isCompleted) {
      openGate!.complete();
    }
  }

  @override
  Future<void> dispose() async {
    disposals++;
    disposedBeforeOpenFinished = !openFinished;
  }
}

void main() {
  group('NativePlaybackSession', () {
    test(
      'opening is covered by the timeout and the timed out handle is stopped and disposed',
      () async {
        final gate = Completer<void>();
        final handle = _FakeHandle(openGate: gate, stopCompletesOpen: true);
        final session = NativePlaybackSession(
          openTimeout: const Duration(milliseconds: 20),
          openDrainTimeout: const Duration(milliseconds: 30),
        );

        expect(await session.open(handle), NativeOpenResult.timedOut);
        await Future<void>.delayed(Duration.zero);
        expect(session.current, isNull);
        expect(handle.stops, 1);
        expect(handle.disposals, 1);
        expect(handle.disposedBeforeOpenFinished, isFalse);

        expect(session.current, isNull);
        expect(handle.disposals, 1);
      },
    );

    test(
      'late completion after the cancellation grace cannot become active again',
      () async {
        final gate = Completer<void>();
        final handle = _FakeHandle(openGate: gate);
        final session = NativePlaybackSession(
          openTimeout: const Duration(milliseconds: 10),
          openDrainTimeout: const Duration(milliseconds: 10),
          disposeTimeout: const Duration(milliseconds: 10),
        );

        expect(await session.open(handle), NativeOpenResult.timedOut);
        await Future<void>.delayed(const Duration(milliseconds: 30));
        expect(handle.disposals, 1);
        expect(
          handle.disposedBeforeOpenFinished,
          isTrue,
        ); // bounded force path after stop grace
        gate.complete();
        await Future<void>.delayed(Duration.zero);
        expect(session.current, isNull);
        expect(handle.disposals, 1);
      },
    );

    test(
      'a slow opening that completes before the deadline becomes current and releases cleanly',
      () async {
        final gate = Completer<void>();
        final handle = _FakeHandle(openGate: gate);
        final session = NativePlaybackSession(
          openTimeout: const Duration(seconds: 1),
        );
        final opening = session.open(handle);
        await Future<void>.delayed(const Duration(milliseconds: 10));
        gate.complete();

        expect(await opening, NativeOpenResult.opened);
        expect(session.current, same(handle));
        await session.release();
        expect(session.current, isNull);
        expect(handle.disposals, 1);
      },
    );

    test(
      'a newer source cancels the older pending open and remains the only active player',
      () async {
        final gate = Completer<void>();
        final old = _FakeHandle(openGate: gate, stopCompletesOpen: true);
        final current = _FakeHandle();
        final session = NativePlaybackSession(
          openTimeout: const Duration(seconds: 1),
        );
        final oldOpening = session.open(old);

        expect(await session.open(current), NativeOpenResult.opened);
        expect(await oldOpening, NativeOpenResult.superseded);
        expect(old.stops, 1);
        expect(old.disposals, 1);
        expect(old.disposedBeforeOpenFinished, isFalse);
        expect(session.current, same(current));
        await session.release();
        expect(current.disposals, 1);
      },
    );

    test(
      'closing while opening cancels the pending handle and blocks late completion',
      () async {
        final gate = Completer<void>();
        final handle = _FakeHandle(openGate: gate);
        final session = NativePlaybackSession(
          openTimeout: const Duration(seconds: 1),
          openDrainTimeout: const Duration(milliseconds: 30),
        );
        final opening = session.open(handle);

        await session.release();
        expect(handle.stops, 1);
        expect(handle.disposals, 1);
        expect(handle.disposedBeforeOpenFinished, isTrue);
        gate.complete();
        expect(await opening, NativeOpenResult.superseded);
        expect(session.current, isNull);
        expect(handle.disposals, 1);
        expect(handle.disposedBeforeOpenFinished, isTrue);
      },
    );

    test(
      'native open failure is reported as failure and releases its handle',
      () async {
        final handle = _FakeHandle(failOpen: true);
        final session = NativePlaybackSession();

        expect(await session.open(handle), NativeOpenResult.failed);
        await Future<void>.delayed(Duration.zero);
        expect(session.current, isNull);
        expect(handle.disposals, 1);
      },
    );

    test(
      'dispose prevents callbacks from a pending opening becoming active',
      () async {
        final gate = Completer<void>();
        final handle = _FakeHandle(openGate: gate);
        final session = NativePlaybackSession(
          openTimeout: const Duration(seconds: 1),
          openDrainTimeout: const Duration(milliseconds: 30),
        );
        final opening = session.open(handle);

        await session.dispose();
        gate.complete();
        expect(await opening, NativeOpenResult.superseded);
        expect(session.current, isNull);
        expect(handle.disposals, 1);
        expect(await session.open(_FakeHandle()), NativeOpenResult.superseded);
      },
    );
  });

  test(
    'network interruption retries the same source only up to the configured limit',
    () {
      final failover = Failover(2, maxRetries: 2);
      expect(
        failover.onFailure(duringPlayback: true),
        FailoverAction.retrySame,
      );
      expect(
        failover.onFailure(duringPlayback: true),
        FailoverAction.retrySame,
      );
      expect(
        failover.onFailure(duringPlayback: true),
        FailoverAction.nextSource,
      );
      expect(
        failover.onFailure(duringPlayback: true),
        FailoverAction.retrySame,
      );
    },
  );
}
