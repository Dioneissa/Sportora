/// État d'accès du compte, tel que calculé par le serveur (`GET /v1/me/access`). Le client n'invente rien :
/// il affiche ce que le serveur a décidé avec son horloge.
class AccessInfo {
  final String status; // new | trial_active | trial_expired | payment_pending | subscription_active | subscription_expired | suspended
  final bool entitled;
  final String? planName, message;
  final DateTime? startedAt, endsAt;
  final int? daysLeft;
  final int? secondsLeft;
  final bool trialOffered, trialStarted;
  /// Raison serveur d'un essai refusé (déjà utilisé, appareil déjà vu…), à montrer telle quelle.
  final String? trialDenied;

  const AccessInfo({
    required this.status, required this.entitled, this.planName, this.message, this.startedAt, this.endsAt,
    this.daysLeft, this.secondsLeft, this.trialOffered = false, this.trialStarted = false, this.trialDenied,
  });

  factory AccessInfo.fromJson(Map<String, dynamic> j) {
    final t = j['trial'] is Map ? Map<String, dynamic>.from(j['trial'] as Map) : const <String, dynamic>{};
    DateTime? d(Object? v) => v is String ? DateTime.tryParse(v)?.toLocal() : null;
    return AccessInfo(
      status: (j['status'] ?? 'new') as String,
      entitled: j['entitled'] == true,
      planName: j['planName'] as String?,
      message: j['message'] as String?,
      startedAt: d(j['startedAt']),
      endsAt: d(j['endsAt']),
      daysLeft: (j['daysLeft'] as num?)?.toInt(),
      secondsLeft: (j['secondsLeft'] as num?)?.toInt(),
      trialOffered: t['offered'] == true,
      trialStarted: t['started'] == true,
      trialDenied: t['denied'] is Map ? (t['denied'] as Map)['message'] as String? : null,
    );
  }

  bool get isTrial => status == 'trial_active';
  bool get isTrialExpired => status == 'trial_expired';
  bool get isSubscribed => status == 'subscription_active';
  bool get isSubscriptionExpired => status == 'subscription_expired';
  bool get isSuspended => status == 'suspended';
  bool get isPending => status == 'payment_pending';

  /// Libellé court du statut (jamais une valeur technique affichée à l'utilisateur).
  String get label => switch (status) {
        'trial_active' => 'Essai gratuit en cours',
        'trial_expired' => 'Essai terminé',
        'payment_pending' => 'Paiement en attente',
        'subscription_active' => 'Abonnement actif',
        'subscription_expired' => 'Abonnement expiré',
        'suspended' => 'Compte suspendu',
        _ => 'Aucun abonnement',
      };

  /// « 3 jours restants », « moins d'un jour restant » : calculé depuis les secondes du serveur.
  String? get remainingText {
    final s = secondsLeft;
    if (s == null) return null;
    if (s <= 0) return null;
    final days = (s / 86400).ceil();
    if (s < 86400) return "moins d'un jour restant";
    return days == 1 ? '1 jour restant' : '$days jours restants';
  }

  static String formatDate(DateTime? d) =>
      d == null ? 'Non disponible' : '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}';
}
