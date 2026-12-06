import 'package:flutter/material.dart';
import '../models/access.dart';
import '../theme.dart';

/// Bandeau d'état du compte au-dessus de la navigation : essai en cours, essai ou abonnement terminé, paiement en attente,
/// compte suspendu. Rien n'est affiché pour un visiteur, un nouveau compte sans essai, ni un abonné actif.
/// Les textes viennent du serveur (`message`) ; le bouton ouvre l'écran des offres.
class AccessBanner extends StatelessWidget {
  final AccessInfo? access;
  final VoidCallback onSubscribe;
  const AccessBanner({super.key, required this.access, required this.onSubscribe});

  @override
  Widget build(BuildContext context) {
    final a = access;
    if (a == null) return const SizedBox.shrink();
    if (a.isTrial) {
      final left = a.remainingText;
      return _bar(
        icon: Icons.timer_outlined,
        text: left == null ? 'Essai gratuit en cours' : 'Essai gratuit : $left',
        action: 'Voir les offres',
        onTap: onSubscribe,
        key: const ValueKey('banner-trial'),
      );
    }
    if (a.isTrialExpired || a.isSubscriptionExpired) {
      return _bar(
        icon: Icons.lock_clock_outlined,
        text: a.isTrialExpired ? "Votre essai est terminé" : 'Votre abonnement a expiré',
        action: "S'abonner maintenant",
        onTap: onSubscribe,
        strong: true,
        key: const ValueKey('banner-expired'),
      );
    }
    if (a.isPending) {
      return _bar(icon: Icons.hourglass_empty, text: 'Paiement en attente de confirmation', key: const ValueKey('banner-pending'));
    }
    if (a.isSuspended) {
      return _bar(icon: Icons.block, text: a.message ?? 'Votre compte est suspendu.', key: const ValueKey('banner-suspended'));
    }
    return const SizedBox.shrink();
  }

  Widget _bar({required IconData icon, required String text, String? action, VoidCallback? onTap, bool strong = false, Key? key}) {
    return Material(
      key: key,
      color: strong ? AppColors.accent : AppColors.surface2,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
        child: Row(children: [
          Icon(icon, size: 18, color: strong ? AppColors.onAccent : AppColors.accent),
          const SizedBox(width: 8),
          Expanded(child: Text(text, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: strong ? AppColors.onAccent : AppColors.text))),
          if (action != null)
            TextButton(
              onPressed: onTap,
              style: TextButton.styleFrom(foregroundColor: strong ? AppColors.onAccent : AppColors.accent, visualDensity: VisualDensity.compact,
                  textStyle: const TextStyle(fontWeight: FontWeight.w800, decoration: TextDecoration.underline)),
              child: Text(action),
            ),
        ]),
      ),
    );
  }
}

/// Carte « Mon accès » du Profil : statut, offre, date de début et de fin, tels que connus du serveur.
class AccessCard extends StatelessWidget {
  final AccessInfo access;
  final VoidCallback onSubscribe;
  const AccessCard({super.key, required this.access, required this.onSubscribe});

  @override
  Widget build(BuildContext context) {
    final a = access;
    final showStart = a.isTrial || a.isTrialExpired || a.isSubscribed || a.isSubscriptionExpired;
    final endLabel = (a.isTrial || a.isSubscribed) ? 'Fin' : 'Terminé le';
    return Card(
      key: const ValueKey('access-card'),
      color: AppColors.surface,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Mon accès', style: display(18)),
          const SizedBox(height: 6),
          Text(a.label, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700), key: const ValueKey('access-status')),
          if (a.planName != null && (a.isTrial || a.isSubscribed || a.isSubscriptionExpired))
            Text('Offre : ${a.planName}', style: const TextStyle(color: AppColors.muted, fontSize: 13)),
          if (showStart) ...[
            const SizedBox(height: 6),
            Text('Début : ${AccessInfo.formatDate(a.startedAt)}', style: const TextStyle(color: AppColors.muted, fontSize: 13)),
            Text('$endLabel : ${AccessInfo.formatDate(a.endsAt)}', style: const TextStyle(color: AppColors.muted, fontSize: 13)),
            if (a.remainingText != null && (a.isTrial || a.isSubscribed))
              Text(a.remainingText![0].toUpperCase() + a.remainingText!.substring(1), style: const TextStyle(color: AppColors.accent, fontSize: 13, fontWeight: FontWeight.w600)),
          ],
          if (a.message != null && !a.isTrial && !a.isSubscribed) ...[
            const SizedBox(height: 6),
            Text(a.message!, style: const TextStyle(color: AppColors.muted, fontSize: 13)),
          ],
          if (a.isTrialExpired || a.isSubscriptionExpired || a.status == 'new') ...[
            const SizedBox(height: 10),
            FilledButton(onPressed: onSubscribe, child: const Text("S'abonner maintenant")),
          ],
          if (a.isTrialExpired || a.isSubscriptionExpired)
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Text('Vos favoris, votre historique et vos données sont conservés.', style: TextStyle(color: AppColors.muted, fontSize: 12)),
            ),
        ]),
      ),
    );
  }
}
