import 'dart:async';
import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../config.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import '../theme.dart';
import 'login_screen.dart';

typedef LoginLauncher = Future<bool?> Function(BuildContext context, {required bool signUp});

bool _defaultLoggedIn() => Config.authEnabled && Supabase.instance.client.auth.currentSession != null;
Future<bool?> _defaultLogin(BuildContext c, {required bool signUp}) =>
    Navigator.of(c).push<bool>(MaterialPageRoute(builder: (_) => LoginScreen(initialSignUp: signUp)));

/// Présentation Premium : avantages, tarifs, « Devenir Premium », « Créer un compte », « Se connecter ».
/// Se ferme avec `true` quand l'abonnement a été activé (le backend l'a confirmé), pour revenir au match.
class PremiumScreen extends StatefulWidget {
  final ApiClient api;
  final String? reason; // ex. le match qui a déclenché l'écran
  final bool Function() isLoggedIn;
  final LoginLauncher login;
  const PremiumScreen({super.key, required this.api, this.reason, this.isLoggedIn = _defaultLoggedIn, this.login = _defaultLogin});
  @override
  State<PremiumScreen> createState() => _PremiumScreenState();
}

class _PremiumScreenState extends State<PremiumScreen> {
  late Future<({String paymentsMode, List<PlanOffer> plans})> _plans = widget.api.plans();
  String? _selected;
  bool get _logged => widget.isLoggedIn();

  static const _benefits = [
    (Icons.live_tv, 'Tous les matchs en direct', 'Les flux réservés aux abonnés, là où les droits le permettent.'),
    (Icons.devices, 'Plusieurs appareils', 'Téléphone, tablette, ordinateur ou TV avec le même compte.'),
    (Icons.notifications_active_outlined, 'Un seul compte', 'Favoris et abonnement retrouvés partout.'),
    (Icons.cancel_outlined, 'Sans engagement', 'Annulable à tout moment : l\'accès reste valable jusqu\'à la fin de la période payée.'),
  ];

  Future<void> _login({required bool signUp}) async {
    await widget.login(context, signUp: signUp);
    if (mounted) setState(() {});
  }

  Future<void> _subscribe(PlanOffer plan, String mode) async {
    if (!_logged) {
      final ok = await widget.login(context, signUp: true);
      if (ok != true || !mounted) return;
      setState(() {});
    }
    if (!mounted) return;
    final done = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => CheckoutScreen(api: widget.api, plan: plan, mode: mode)));
    if (done == true && mounted) Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Sportora Premium')),
        body: ListView(padding: const EdgeInsets.all(20), children: [
          Text('Regardez tout le sport,\nsans limite.', style: display(34, color: AppColors.accent)),
          if (widget.reason != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(widget.reason!, style: const TextStyle(color: AppColors.muted))),
          const SizedBox(height: 16),
          for (final b in _benefits)
            ListTile(contentPadding: EdgeInsets.zero, leading: Icon(b.$1, color: AppColors.accent), title: Text(b.$2, style: const TextStyle(fontWeight: FontWeight.w700)), subtitle: Text(b.$3)),
          const Divider(height: 32),
          FutureBuilder(
            future: _plans,
            builder: (context, s) {
              if (s.connectionState != ConnectionState.done) return const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()));
              if (s.hasError) {
                return Column(children: [Text('${s.error}'), TextButton(onPressed: () => setState(() => _plans = widget.api.plans()), child: const Text('Réessayer'))]);
              }
              final r = s.data!;
              if (r.plans.isEmpty) {
                return const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('Les tarifs Premium seront affichés prochainement.', style: TextStyle(color: AppColors.muted))));
              }
              _selected ??= r.plans.first.code;
              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text('Choisissez votre offre', style: display(22)),
                const SizedBox(height: 8),
                for (final p in r.plans)
                  Card(
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: _selected == p.code ? AppColors.accent : AppColors.line, width: _selected == p.code ? 2 : 1)),
                    child: ListTile(
                      onTap: () => setState(() => _selected = p.code),
                      leading: Icon(_selected == p.code ? Icons.radio_button_checked : Icons.radio_button_off, color: AppColors.accent),
                      title: Text(p.name, style: const TextStyle(fontWeight: FontWeight.w700)),
                      subtitle: Text(p.description ?? '${p.durationDays} jours'),
                      trailing: Text(p.priceLabel, style: display(20)),
                    ),
                  ),
                if (r.paymentsMode != 'simulated')
                  const Padding(padding: EdgeInsets.only(top: 8), child: Text('Le paiement en ligne n\'est pas encore activé sur ce service.', style: TextStyle(color: AppColors.muted), textAlign: TextAlign.center)),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: r.paymentsMode != 'simulated' ? null : () => _subscribe(r.plans.firstWhere((p) => p.code == _selected), r.paymentsMode),
                  child: const Text('Devenir Premium'),
                ),
              ]);
            },
          ),
          if (!_logged) ...[
            const SizedBox(height: 12),
            OutlinedButton(onPressed: () => _login(signUp: true), child: const Text('Créer un compte')),
            TextButton(onPressed: () => _login(signUp: false), child: const Text('Se connecter')),
          ] else
            const Padding(padding: EdgeInsets.only(top: 12), child: Text('Vous êtes connecté.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted))),
        ]),
      );
}

/// Paiement. En mode « simulated » (test) aucun argent n'est débité ; l'activation n'a lieu que lorsque le
/// backend confirme le paiement : l'écran interroge l'état réel avant de se fermer.
class CheckoutScreen extends StatefulWidget {
  final ApiClient api;
  final PlanOffer plan;
  final String mode;
  const CheckoutScreen({super.key, required this.api, required this.plan, required this.mode});
  @override
  State<CheckoutScreen> createState() => _CheckoutScreenState();
}

class _CheckoutScreenState extends State<CheckoutScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _pay(bool success) async {
    setState(() { _busy = true; _error = null; });
    try {
      final co = await widget.api.checkout(widget.plan.code);
      final id = co['paymentId'] as String;
      final r = await widget.api.simulatePayment(id, success: success);
      if (!success) {
        if (mounted) setState(() => _error = 'Paiement refusé. Aucun abonnement activé.');
        return;
      }
      // On ne se fie pas à la réponse seule : relecture de l'état côté backend.
      var st = r;
      for (var i = 0; i < 5 && st['premiumActive'] != true; i++) {
        await Future<void>.delayed(const Duration(milliseconds: 400));
        st = await widget.api.paymentStatus(id);
      }
      if (st['premiumActive'] == true) {
        if (mounted) Navigator.of(context).pop(true);
      } else if (mounted) {
        setState(() => _error = 'Paiement non confirmé pour le moment. Réessayez dans un instant.');
      }
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Paiement')),
        body: ListView(padding: const EdgeInsets.all(20), children: [
          Text(widget.plan.name, style: display(28)),
          Text(widget.plan.priceLabel, style: display(40, color: AppColors.accent)),
          Text('${widget.plan.durationDays} jours · jusqu\'à ${widget.plan.maxDevices} appareils', style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 16),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(14),
              child: Row(children: [
                Icon(Icons.science_outlined, color: AppColors.accent), SizedBox(width: 12),
                Expanded(child: Text('Mode TEST : aucun argent réel n\'est débité. Les paiements Wave, Orange Money et carte seront branchés avec vos identifiants marchands.')),
              ]),
            ),
          ),
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: const TextStyle(color: AppColors.live))),
          const SizedBox(height: 20),
          FilledButton(onPressed: _busy ? null : () => _pay(true), child: Text(_busy ? '...' : 'Payer (simulation)')),
          TextButton(onPressed: _busy ? null : () => _pay(false), child: const Text('Simuler un paiement refusé')),
        ]),
      );
}
