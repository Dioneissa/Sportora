import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';
import '../config.dart';
import '../models/tv.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/access_gate.dart';
import '../widgets/live_player.dart';
import 'login_screen.dart';

/// Lecture d'une chaîne (ou d'une chaîne pour un match donné). Le serveur décide de tout : droits, pays, abonnement, appareil.
/// Un refus affiche un message clair et ne démarre aucun flux ; un flux en panne ne bloque pas l'écran.
class TvPlayerScreen extends StatefulWidget {
  final ApiClient api;
  final String channelId, title;
  final String? matchId;
  const TvPlayerScreen({super.key, required this.api, required this.channelId, required this.title, this.matchId});
  @override
  State<TvPlayerScreen> createState() => _TvPlayerScreenState();
}

class _TvPlayerScreenState extends State<TvPlayerScreen> {
  int _epoch = 0; // change après un abonnement ou une connexion : le lecteur redemande l'accès
  List<String> _links = const [];

  Future<List<PlayableSource>> _load() async {
    final p = await widget.api.tvPlay(widget.channelId, matchId: widget.matchId);
    if (mounted && p.officialLinks.join() != _links.join()) setState(() => _links = p.officialLinks);
    return p.sources;
  }

  Widget _refused(BuildContext context, Object e, VoidCallback retry) {
    final api = e is ApiException ? e : null;
    final reason = api?.reason;
    final needsLogin = api?.unauthorized == true || (reason == 'plan' && api?.loggedIn == false);
    final retryable = api == null || (api.reason == null && api.status != 401);
    return AspectRatio(
      aspectRatio: 16 / 9,
      child: Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: AppColors.surface, border: Border.all(color: AppColors.line), borderRadius: BorderRadius.circular(12)),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          Icon(reason == 'plan' ? Icons.lock_outline : Icons.block, color: reason == 'plan' ? AppColors.accent : AppColors.muted),
          const SizedBox(height: 8),
          Text('$e', textAlign: TextAlign.center),
          const SizedBox(height: 12),
          Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
            if (reason == 'plan')
              FilledButton(
                onPressed: () async {
                  final ok = await showAccessGate(context, api: widget.api, subject: widget.title, channel: true);
                  if (ok && mounted) setState(() => _epoch++);
                },
                child: const Text('Voir les offres'),
              ),
            if (needsLogin && Config.authEnabled)
              OutlinedButton(
                onPressed: () async {
                  final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => const LoginScreen()));
                  if (ok == true && mounted) setState(() => _epoch++);
                },
                child: const Text('Se connecter'),
              ),
            if (retryable) FilledButton(onPressed: retry, child: const Text('Réessayer')),
          ]),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(widget.title)),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          LivePlayer(
            key: ValueKey(_epoch),
            load: _load,
            errorBuilder: _refused,
            // Les messages bruts du moteur peuvent inclure l'URL de lecture et son jeton ; le code suffit au diagnostic.
            onError: (code, _, sourceId) => widget.api.tvReportError(channelId: widget.channelId, sourceId: sourceId, matchId: widget.matchId, code: code),
          ),
          for (final url in _links)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: OutlinedButton.icon(
                icon: const Icon(Icons.open_in_new),
                label: const Text('Regarder chez le diffuseur officiel'),
                onPressed: () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
              ),
            ),
        ]),
      );
}
