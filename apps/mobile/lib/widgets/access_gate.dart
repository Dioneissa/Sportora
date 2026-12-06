import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../config.dart';
import '../device_session.dart';
import 'iptv_offers.dart';
import '../models/access.dart';
import '../screens/login_screen.dart';
import '../screens/premium_screen.dart';
import '../services/api_client.dart';
import '../theme.dart';

typedef GateLogin = Future<bool?> Function(BuildContext context);

bool _loggedIn() => Config.authEnabled && Supabase.instance.client.auth.currentSession != null;
Future<bool?> _login(BuildContext c) => Navigator.of(c).push<bool>(MaterialPageRoute(builder: (_) => const LoginScreen(initialSignUp: true)));

/// Fenêtre d'accès unique pour TOUT contenu en direct (match de n'importe quel sport, événement, chaîne TV) :
/// test gratuit en un clic, abonnement, fin d'essai. Les décisions viennent du serveur ; ici on ne fait que les présenter.
/// Renvoie `true` quand le client a maintenant accès (essai créé ou abonnement activé) : l'appelant relit le contenu et lance le lecteur.
Future<bool> showAccessGate(
  BuildContext context, {
  required ApiClient api,
  required String subject,
  bool channel = false,
  bool Function()? isLoggedIn,
  GateLogin? login,
}) async {
  // Test gratuit et abonnements = playlists IPTV (même moteur que l'activation manuelle) : parcours par appareil, sans compte obligatoire.
  final session = DeviceSession.current;
  if (session != null) {
    final nav = Navigator.of(context);
    final done = await showModalBottomSheet<bool>(
      context: context, isScrollControlled: true, showDragHandle: true,
      builder: (_) => IptvGateSheet(api: api, session: session, subject: subject, channel: channel),
    );
    if (done == true) { nav.popUntil((r) => r.isFirst); session.requestTab.value = 5; } // l'accès est ouvert : on affiche tout de suite le catalogue IPTV
    return false;
  }
  final ok = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => AccessGateSheet(api: api, subject: subject, channel: channel, isLoggedIn: isLoggedIn ?? _loggedIn, login: login ?? _login),
  );
  return ok == true;
}

class AccessGateSheet extends StatefulWidget {
  final ApiClient api;
  final String subject;
  final bool channel;
  final bool Function() isLoggedIn;
  final GateLogin login;
  const AccessGateSheet({super.key, required this.api, required this.subject, required this.channel, required this.isLoggedIn, required this.login});
  @override
  State<AccessGateSheet> createState() => _AccessGateSheetState();
}

class _AccessGateSheetState extends State<AccessGateSheet> {
  late final Future<({bool offered, AccessInfo? access})> _load = _fetch();
  bool _busy = false;
  String? _error;
  bool _trialRefused = false;

  Future<({bool offered, AccessInfo? access})> _fetch() async {
    final offered = await widget.api.trialOffered();
    final access = widget.isLoggedIn() ? await widget.api.access() : null;
    return (offered: offered, access: access);
  }

  Future<void> _trial() async {
    setState(() { _busy = true; _error = null; });
    try {
      if (!widget.isLoggedIn()) {
        final ok = await widget.login(context);
        if (ok != true || !widget.isLoggedIn()) { if (mounted) setState(() => _busy = false); return; }
      }
      final a = await widget.api.claimTrial();
      if (!mounted) return;
      if (a.isTrial || a.isSubscribed) { Navigator.of(context).pop(true); return; }
      setState(() { _busy = false; _trialRefused = true; _error = a.trialDenied ?? "L'essai gratuit n'est pas disponible pour ce compte."; });
    } on ApiException catch (e) {
      if (mounted) setState(() { _busy = false; _error = e.message; });
    }
  }

  Future<void> _subscribe() async {
    final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api, reason: widget.subject)));
    if (ok == true && mounted) Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) {
    final what = widget.channel ? 'cette chaîne' : 'ce match';
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        child: FutureBuilder<({bool offered, AccessInfo? access})>(
          future: _load,
          builder: (context, snap) {
            if (snap.connectionState != ConnectionState.done) {
              return const SizedBox(height: 140, child: Center(child: CircularProgressIndicator()));
            }
            final offered = snap.data?.offered ?? false;
            final a = snap.data?.access;
            final suspended = a?.isSuspended == true;
            final included = a != null && a.entitled; // accès actif mais ce contenu n'est pas dans l'offre
            // Éligible au test : visiteur, ou compte « nouveau » ; jamais après un essai/abonnement, ni si refusé à l'instant.
            final canTrial = offered && !suspended && !included && !_trialRefused && (a == null || a.status == 'new');
            final expired = a != null && (a.isTrialExpired || a.isSubscriptionExpired);
            final title = suspended ? 'Compte suspendu'
                : included ? "Ce contenu n'est pas dans votre offre"
                : expired ? (a.isTrialExpired ? "Votre essai est terminé" : 'Votre abonnement a expiré')
                : 'Regarder $what en direct sur SPORTORA !';
            final body = suspended ? (a?.message ?? "Votre compte est temporairement suspendu : l'accès aux contenus est bloqué.")
                : included ? 'Choisissez une offre qui comprend $what.'
                : expired ? 'Abonnez-vous pour continuer à regarder. Votre compte, vos favoris et votre historique sont conservés.'
                : 'Pour accéder à la diffusion, choisissez votre accès :';
            return Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(title, textAlign: TextAlign.center, style: display(24), key: const ValueKey('gate-title')),
              const SizedBox(height: 8),
              Text(body, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
              if (_error != null) ...[
                const SizedBox(height: 10),
                Text(_error!, textAlign: TextAlign.center, key: const ValueKey('gate-error'), style: const TextStyle(color: AppColors.live)),
              ],
              const SizedBox(height: 16),
              if (canTrial)
                FilledButton.icon(
                  key: const ValueKey('gate-trial'),
                  icon: _busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.play_circle_outline),
                  label: const Text('Obtenir mon test gratuit'),
                  onPressed: _busy ? null : _trial,
                ),
              if (!suspended) ...[
                if (canTrial) const SizedBox(height: 8),
                canTrial
                    ? OutlinedButton(key: const ValueKey('gate-plans'), onPressed: _busy ? null : _subscribe, child: const Text('Voir les abonnements'))
                    : FilledButton(key: const ValueKey('gate-plans'), onPressed: _busy ? null : _subscribe, child: Text(expired ? "S'abonner maintenant" : 'Voir les abonnements')),
              ],
              TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Plus tard')),
            ]);
          },
        ),
      ),
    );
  }
}

/// Fenêtre d'accès par appareil : « Obtenir mon test gratuit » ou choix d'une offre, puis ouverture immédiate du catalogue IPTV.
class IptvGateSheet extends StatelessWidget {
  final ApiClient api;
  final DeviceSession session;
  final String subject;
  final bool channel;
  const IptvGateSheet({super.key, required this.api, required this.session, required this.subject, required this.channel});

  @override
  Widget build(BuildContext context) {
    final a = session.access;
    final what = channel ? 'cette chaîne' : 'ce match';
    final expired = a != null && (a.status == 'trial_expired' || a.status == 'subscription_expired');
    final title = a?.status == 'suspended' || a?.status == 'revoked' || a?.status == 'blocked' ? a!.label
        : expired ? (a.status == 'trial_expired' ? 'Votre essai est terminé' : 'Votre abonnement a expiré')
        : 'Regarder $what en direct sur SPORTORA !';
    final body = expired ? 'Abonnez-vous pour continuer à regarder.' : 'Pour accéder à la diffusion, choisissez votre accès :';
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(title, textAlign: TextAlign.center, style: display(24), key: const ValueKey('gate-title')),
          const SizedBox(height: 8),
          Text(body, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 16),
          IptvOffersPanel(api: api, session: session, onActivated: () => Navigator.of(context).pop(true)),
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Plus tard')),
        ]),
      ),
    );
  }
}
