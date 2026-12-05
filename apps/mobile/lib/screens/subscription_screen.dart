import 'package:flutter/material.dart';
import '../services/api_client.dart';
import '../theme.dart';
import 'premium_screen.dart';

/// Mon abonnement : statut, dates, historique des paiements, annulation/reprise, appareils autorisés.
class SubscriptionScreen extends StatefulWidget {
  final ApiClient api;
  const SubscriptionScreen({super.key, required this.api});
  @override
  State<SubscriptionScreen> createState() => _SubscriptionScreenState();
}

class _SubscriptionScreenState extends State<SubscriptionScreen> {
  late Future<List<Map<String, dynamic>>> _f = _load();
  Future<List<Map<String, dynamic>>> _load() async => [await widget.api.subscription(), await widget.api.devices()];
  void _reload() => setState(() => _f = _load());

  static const _labels = {
    'active': 'Actif', 'cancelling': 'Annulé · actif jusqu\'à la fin de la période', 'expired': 'Expiré', 'cancelled': 'Annulé',
    'past_due': 'Paiement en retard', 'none': 'Aucun abonnement',
  };
  String _date(Object? iso) {
    final d = DateTime.tryParse('$iso')?.toLocal();
    return d == null ? '–' : '${d.day.toString().padLeft(2, '0')}/${d.month.toString().padLeft(2, '0')}/${d.year}';
  }

  Future<void> _act(Future<void> Function() f) async {
    try { await f(); } on ApiException catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
    }
    _reload();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Mon abonnement')),
        body: FutureBuilder<List<Map<String, dynamic>>>(
          future: _f,
          builder: (context, s) {
            if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
            if (s.hasError) return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [Text('${s.error}'), TextButton(onPressed: _reload, child: const Text('Réessayer'))]));
            final sub = s.data![0], dev = s.data![1];
            final status = '${sub['status']}';
            final info = sub['subscription'] as Map?;
            final pays = (sub['payments'] as List).cast<Map>();
            final devices = (dev['devices'] as List).cast<Map>();
            return ListView(padding: const EdgeInsets.all(16), children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(info?['plan'] != null ? '${info!['plan']}' : 'Gratuit', style: display(26)),
                    const SizedBox(height: 4),
                    Text(_labels[status] ?? status, style: const TextStyle(color: AppColors.accent, fontWeight: FontWeight.w700)),
                    if (info != null) ...[
                      const SizedBox(height: 8),
                      Text('Début : ${_date(info['startedAt'])}'),
                      Text('${status == 'active' ? 'Renouvellement / fin' : 'Fin'} : ${_date(info['endsAt'])}'),
                    ],
                  ]),
                ),
              ),
              const SizedBox(height: 8),
              if (status == 'active') OutlinedButton(onPressed: () => _act(widget.api.cancelSubscription), child: const Text('Annuler l\'abonnement')),
              if (status == 'cancelling') FilledButton(onPressed: () => _act(widget.api.resumeSubscription), child: const Text('Reprendre l\'abonnement')),
              if (status == 'active' || status == 'cancelling')
                TextButton(
                  onPressed: () async { await Navigator.of(context).push(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api, reason: 'Prolonger votre abonnement'))); _reload(); },
                  child: const Text('Renouveler / prolonger'),
                ),
              if (status == 'none' || status == 'expired' || status == 'cancelled')
                FilledButton(
                  onPressed: () async { await Navigator.of(context).push(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api))); _reload(); },
                  child: const Text('Devenir Premium'),
                ),
              const SizedBox(height: 16),
              Text('Appareils autorisés${dev['max'] != null ? ' (${devices.length}/${dev['max']})' : ''}', style: display(20)),
              if (devices.isEmpty) const Padding(padding: EdgeInsets.all(8), child: Text('Aucun appareil enregistré.', style: TextStyle(color: AppColors.muted))),
              for (final d in devices)
                ListTile(
                  leading: const Icon(Icons.devices_other),
                  title: Text('${d['platform'] ?? 'Appareil'}'),
                  subtitle: Text('Dernier usage : ${_date(d['last_seen_at'])}'),
                  trailing: IconButton(tooltip: 'Retirer', icon: const Icon(Icons.delete_outline), onPressed: () => _act(() => widget.api.removeDevice('${d['id']}'))),
                ),
              const SizedBox(height: 16),
              Text('Historique des paiements', style: display(20)),
              if (pays.isEmpty) const Padding(padding: EdgeInsets.all(8), child: Text('Aucun paiement.', style: TextStyle(color: AppColors.muted))),
              for (final p in pays)
                ListTile(
                  dense: true,
                  title: Text('${p['plans'] is Map ? p['plans']['name'] : ''} · ${((p['amount_cents'] as int) / 100).toStringAsFixed(0)} ${('${p['currency']}').trim()}'),
                  subtitle: Text('${_date(p['created_at'])}${p['provider'] == 'simulated' ? ' · test' : ''}'),
                  trailing: Text({'paid': 'Payé', 'pending': 'En attente', 'failed': 'Refusé', 'refunded': 'Remboursé'}['${p['status']}'] ?? '${p['status']}'),
                ),
            ]);
          },
        ),
      );
}
