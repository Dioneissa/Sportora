import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../config.dart';
import '../theme.dart';
import '../models/access.dart';
import '../services/api_client.dart';
import '../widgets/access_banner.dart';
import 'login_screen.dart';
import 'premium_screen.dart';
import 'subscription_screen.dart';

/// Compte : connexion / déconnexion. Les réglages (pays, qualité, alertes) viendront avec l'écran complet.
class ProfileScreen extends StatefulWidget {
  final ApiClient? api;
  const ProfileScreen({super.key, this.api});
  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  late Future<AccessInfo?> _access = _loadAccess();
  Future<AccessInfo?> _loadAccess() => _session == null || widget.api == null ? Future.value(null) : widget.api!.access();

  void _subscribe() {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api!))).then((_) {
      if (mounted) setState(() { _access = _loadAccess(); });
    });
  }

  Session? get _session => Config.authEnabled ? Supabase.instance.client.auth.currentSession : null;

  Future<void> _toggle() async {
    if (_session != null) {
      await Supabase.instance.client.auth.signOut();
    } else {
      await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const LoginScreen()));
    }
    if (mounted) setState(() { _access = _loadAccess(); });
  }

  @override
  Widget build(BuildContext context) {
    final email = _session?.user.email;
    return Scaffold(
      appBar: AppBar(title: const Text('Profil')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Row(children: [
          CircleAvatar(
            radius: 31,
            backgroundColor: AppColors.accent,
            child: Text(email == null ? '?' : email.substring(0, 1).toUpperCase(),
                style: display(26, color: AppColors.onAccent)),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(email ?? 'Invité', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 2),
              Text(email == null ? 'Les scores sont accessibles sans compte' : 'Compte connecté',
                  style: const TextStyle(fontSize: 13, color: AppColors.muted)),
            ]),
          ),
        ]),
        const SizedBox(height: 24),
        if (widget.api != null && _session != null)
          FutureBuilder<AccessInfo?>(
            future: _access,
            builder: (_, snap) => snap.data == null ? const SizedBox.shrink() : Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: AccessCard(access: snap.data!, onSubscribe: _subscribe),
            ),
          ),
        if (widget.api != null) ...[
          FilledButton.icon(
            icon: const Icon(Icons.workspace_premium),
            label: const Text('Sportora Premium'),
            onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api!))),
          ),
          if (_session != null)
            ListTile(
              leading: const Icon(Icons.receipt_long_outlined), title: const Text('Mon abonnement'), trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => SubscriptionScreen(api: widget.api!))),
            ),
          const SizedBox(height: 8),
        ],
        if (Config.authEnabled)
          _session != null
              ? OutlinedButton(onPressed: _toggle, child: const Text('Se déconnecter'))
              : FilledButton(onPressed: _toggle, child: const Text('Se connecter')),
        if (!Config.authEnabled)
          const Text('Connexion non configurée sur cette version.', style: TextStyle(color: AppColors.muted)),
      ]),
    );
  }
}
