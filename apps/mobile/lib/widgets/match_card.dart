import 'package:flutter/material.dart';
import '../models/models.dart';

String formatKickoff(DateTime t) {
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(t.day)}/${two(t.month)} ${two(t.hour)}:${two(t.minute)}';
}

class MatchCard extends StatelessWidget {
  final MatchItem match;
  final VoidCallback onTap;
  const MatchCard({super.key, required this.match, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final live = match.status == MatchStatus.live;
    return Card(
      clipBehavior: Clip.antiAlias,
      // InkWell est focusable : navigation à la télécommande (Android TV) et au clavier.
      child: InkWell(
        onTap: onTap,
        focusColor: cs.primary.withValues(alpha: 0.25),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(child: Text(match.competition,
                  maxLines: 1, overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.labelMedium)),
              _StatusChip(match: match, live: live),
            ]),
            const SizedBox(height: 10),
            _TeamRow(name: match.homeName, score: match.homeScore),
            const SizedBox(height: 6),
            _TeamRow(name: match.awayName, score: match.awayScore),
            if (match.broadcasts.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text('📺 ${match.broadcasts.join(', ')}', maxLines: 1, overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.bodySmall),
            ],
          ]),
        ),
      ),
    );
  }
}

class _TeamRow extends StatelessWidget {
  final String name;
  final int? score;
  const _TeamRow({required this.name, this.score});
  @override
  Widget build(BuildContext context) => Row(children: [
        Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.titleMedium)),
        if (score != null)
          Text('$score', style: Theme.of(context).textTheme.titleLarge),
      ]);
}

class _StatusChip extends StatelessWidget {
  final MatchItem match;
  final bool live;
  const _StatusChip({required this.match, required this.live});
  @override
  Widget build(BuildContext context) {
    final label = switch (match.status) {
      MatchStatus.live => (match.clock != null && match.clock!.isNotEmpty && match.clock != "0'")
          ? 'EN DIRECT · ${match.clock}'
          : 'EN DIRECT',
      MatchStatus.finished => 'Terminé',
      MatchStatus.postponed => 'Reporté',
      MatchStatus.cancelled => 'Annulé',
      MatchStatus.scheduled => formatKickoff(match.startsAt),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: live ? Colors.red : Colors.white12,
        borderRadius: BorderRadius.circular(6),
      ),
      child: Text(label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}
