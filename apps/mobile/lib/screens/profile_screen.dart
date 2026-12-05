import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../config.dart';
import '../theme.dart';
import 'login_screen.dart';

/// Compte : connexion / déconnexion. Les réglages (pays, qualité, alertes) viendront avec l'écran complet.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key});
  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  Session? get _session => Config.authEnabled ? Supabase.instance.client.auth.currentSession : null;

  Future<void> _toggle() async {
    if (_session != null) {
      await Supabase.instance.client.auth.signOut();
    } else {
      await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const LoginScreen()));
    }
    if (mounted) setState(() {});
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
              Text(email == null ? 'Connectez-vous pour accéder aux flux autorisés' : 'Formule Gratuit',
                  style: const TextStyle(fontSize: 13, color: AppColors.muted)),
            ]),
          ),
        ]),
        const SizedBox(height: 24),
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
