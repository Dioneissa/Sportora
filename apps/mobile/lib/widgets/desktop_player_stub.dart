import 'package:flutter/widgets.dart';
import 'live_player.dart'
    show SourceLoader, PlaybackErrorReporter, LoadErrorBuilder;

void initDesktopPlayer() {}

/// Hors ordinateur (web) : jamais utilisé, le lecteur standard prend le relais.
class DesktopLivePlayer extends StatelessWidget {
  final SourceLoader load;
  final PlaybackErrorReporter? onError;
  final LoadErrorBuilder? errorBuilder;
  final bool isLive;
  final bool autoPlay;
  final int maxRetries;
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
  Widget build(BuildContext context) => const SizedBox.shrink();
}
