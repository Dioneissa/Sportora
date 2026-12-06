import 'package:flutter/material.dart';
import '../device_session.dart';
import '../models/player.dart';
import '../services/api_client.dart';
import '../theme.dart';

/// Test gratuit et abonnements IPTV : un seul parcours, le même depuis l'onglet IPTV ou depuis la fenêtre d'accès d'un match.
/// Le serveur décide de tout (éligibilité, prix, durée) ; après un test ou un paiement confirmé l'accès est ouvert tout de suite.
class IptvOffersPanel extends StatefulWidget {
  final ApiClient api;
  final DeviceSession session;
  /// Appelé quand l'appareil vient d'obtenir l'accès (test créé ou paiement confirmé).
  final VoidCallback onActivated;
  const IptvOffersPanel({super.key, required this.api, required this.session, required this.onActivated});
  @override
  State<IptvOffersPanel> createState() => _IptvOffersPanelState();
}

class _IptvOffersPanelState extends State<IptvOffersPanel> {
  late Future<DeviceOffers> _offers = widget.api.deviceOffers();
  bool _busy = false;
  String? _error;

  Future<void> _trial() async {
    setState(() { _busy = true; _error = null; });
    await widget.session.getTrial();
    if (!mounted) return;
    final a = widget.session.access;
    setState(() => _busy = false);
    if (a != null && a.entitled) { widget.onActivated(); return; }
    setState(() => _error = a?.trialDenied ?? widget.session.error ?? "L'essai gratuit n'est pas disponible.");
  }

  Future<void> _buy(DeviceOffer o, DeviceOffers all) async {
    if (all.paymentsMode != 'simulated') return;
    setState(() { _busy = true; _error = null; });
    try {
      final p = await widget.api.deviceCheckout(o.code);
      if (!mounted) return;
      // Mode test : aucun argent n'est débité. Avec un vrai prestataire, cet écran sera remplacé par la page de paiement.
      final ok = await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: const Text('Paiement de test'),
          content: Text("${p.offer} · ${DeviceOffer(code: '', name: '', durationDays: 0, priceCents: p.amountCents, currency: p.currency).priceText}\nAucun argent n'est débité : ceci simule la confirmation du paiement."),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Échec du paiement')),
            FilledButton(key: const ValueKey('pay-confirm'), onPressed: () => Navigator.pop(c, true), child: const Text('Confirmer le paiement')),
          ],
        ),
      );
      if (ok == null) { if (mounted) setState(() => _busy = false); return; }
      final r = await widget.api.deviceSimulate(p.paymentId, ok);
      widget.session.applyAccess(r.access);
      if (!mounted) return;
      setState(() => _busy = false);
      if (r.status == 'paid' && r.access.entitled) { widget.onActivated(); return; }
      setState(() => _error = r.status == 'failed' ? 'Le paiement a échoué. Aucun montant débité.' : "Le paiement n'est pas encore confirmé.");
    } on ApiException catch (e) {
      if (mounted) setState(() { _busy = false; _error = e.message; });
    }
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<DeviceOffers>(
        future: _offers,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) return const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()));
          if (snap.hasError || snap.data == null) {
            return Column(children: [
              Text('${snap.error ?? 'Offres indisponibles'}', textAlign: TextAlign.center),
              OutlinedButton(onPressed: () => setState(() => _offers = widget.api.deviceOffers()), child: const Text('Réessayer')),
            ]);
          }
          final d = snap.data!;
          final a = widget.session.access;
          final active = a != null && a.entitled;
          final st = active ? 'active' : d.trialState;
          final canTrial = st == 'available';
          // Message explicite quand le bouton ne peut pas fonctionner : jamais de bouton mort, jamais de silence.
          final String? trialNote = switch (st) {
            'used' => "Votre période d'essai a déjà été utilisée. Choisissez un abonnement pour continuer.",
            'not_configured' => "Le test gratuit n'est pas encore disponible : aucune offre d'essai n'est configurée par l'administrateur.",
            'available' || 'active' => null,
            _ => d.trialMessage,
          };
          return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (canTrial)
              FilledButton.icon(
                key: const ValueKey('iptv-trial'),
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 18), textStyle: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                icon: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.play_circle_outline),
                label: Text(d.trialDays > 0 ? 'OBTENIR MON TEST GRATUIT (${d.trialDays} ${d.trialDays > 1 ? 'JOURS' : 'JOUR'})' : 'OBTENIR MON TEST GRATUIT'),
                onPressed: _busy ? null : _trial,
              ),
            if (trialNote != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text(trialNote, key: const ValueKey('iptv-trial-note'), textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted))),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(_error!, textAlign: TextAlign.center, key: const ValueKey('iptv-error'), style: const TextStyle(color: AppColors.live))),
            if (d.offers.isNotEmpty) ...[
              const SizedBox(height: 14),
              const Text('Abonnements', style: TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 8),
              for (final o in d.offers)
                Card(
                  color: AppColors.surface,
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Row(children: [Expanded(child: Text(o.name, style: const TextStyle(fontWeight: FontWeight.w700))), Text('${o.priceText} · ${o.durationText}')]),
                      if (o.description != null && o.description!.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(o.description!, style: const TextStyle(color: AppColors.muted, fontSize: 13))),
                      for (final f in o.features) Padding(padding: const EdgeInsets.only(top: 2), child: Text('• $f', style: const TextStyle(fontSize: 13))),
                      const SizedBox(height: 8),
                      Align(
                        alignment: Alignment.centerRight,
                        child: d.paymentsMode == 'simulated'
                            ? FilledButton(key: ValueKey('buy-${o.code}'), onPressed: _busy ? null : () => _buy(o, d), child: const Text("S'abonner"))
                            : const Text("Paiement bientôt disponible", style: TextStyle(color: AppColors.muted)),
                      ),
                    ]),
                  ),
                ),
            ],
            if (d.offers.isEmpty && !active && st != 'available') const Padding(padding: EdgeInsets.all(12), child: Text('Aucun abonnement disponible pour le moment.', textAlign: TextAlign.center, style: TextStyle(color: AppColors.muted))),
          ]);
        },
      );
}
