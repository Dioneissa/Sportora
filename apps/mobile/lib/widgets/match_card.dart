import 'package:flutter/material.dart';
import '../models/models.dart';
import '../theme.dart';

String formatKickoff(DateTime t) {
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(t.day)}/${two(t.month)} ${two(t.hour)}:${two(t.minute)}';
}

/// Minute ou période à afficher à côté de « EN DIRECT » (vide si le fournisseur ne la donne pas).
String? liveDetail(MatchItem m) {
  final c = m.clock;
  if (c == null || c.isEmpty || c == "0'" || c == '0:00') return null;
  return c;
}

class MatchCard extends StatelessWidget {
  final MatchItem match;
  final VoidCallback onTap;
  const MatchCard({super.key, required this.match, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final live = match.status == MatchStatus.live;
    return Card(
      clipBehavior: Clip.antiAlias,
      // InkWell est focusable : navigation à la télécommande (Android TV) et au clavier.
      child: InkWell(
        onTap: onTap,
        focusColor: AppColors.accent.withValues(alpha: 0.18),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Expanded(
                  child: Text(match.competition.toUpperCase(),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600, letterSpacing: 0.5, color: AppColors.muted))),
              _status(live),
            ]),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(child: _Side(name: match.homeName, logo: match.homeLogo)),
              _Score(match: match, live: live),
              Expanded(child: _Side(name: match.awayName, logo: match.awayLogo)),
            ]),
            if (match.broadcasts.isNotEmpty) ...[
              const SizedBox(height: 8),
              Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                const Icon(Icons.tv, size: 14, color: AppColors.muted),
                const SizedBox(width: 6),
                Flexible(
                    child: Text(match.broadcasts.join(' · '),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 12, color: AppColors.muted))),
              ]),
            ],
          ]),
        ),
      ),
    );
  }

  Widget _status(bool live) {
    if (live) return LiveBadge(detail: liveDetail(match));
    final label = switch (match.status) {
      MatchStatus.finished => 'Terminé',
      MatchStatus.postponed => 'Reporté',
      MatchStatus.cancelled => 'Annulé',
      _ => formatKickoff(match.startsAt),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: AppColors.surface2, borderRadius: BorderRadius.circular(99)),
      child: Text(label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}

class _Side extends StatelessWidget {
  final String name;
  final String? logo;
  const _Side({required this.name, this.logo});
  @override
  Widget build(BuildContext context) => Column(mainAxisSize: MainAxisSize.min, children: [
        Crest(name: name, logoUrl: logo, size: 38),
        const SizedBox(height: 6),
        Text(name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
      ]);
}

class _Score extends StatelessWidget {
  final MatchItem match;
  final bool live;
  const _Score({required this.match, required this.live});
  @override
  Widget build(BuildContext context) => ConstrainedBox(
        constraints: const BoxConstraints(minWidth: 84),
        child: Center(
          child: match.hasScore
              ? Text('${match.homeScore} – ${match.awayScore}',
                  style: display(36, color: live ? AppColors.accent : AppColors.text))
              : const Text('vs', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: AppColors.muted)),
        ),
      );
}
