import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import '../models/countries.dart';

class LoginScreen extends StatefulWidget {
  final bool initialSignUp;
  const LoginScreen({super.key, this.initialSignUp = false});
  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _email = TextEditingController();
  final _password = TextEditingController();
  late bool _signUp = widget.initialSignUp;
  bool _busy = false;
  String _country = 'SN';
  String? _error;

  Future<void> _submit() async {
    setState(() { _busy = true; _error = null; });
    final auth = Supabase.instance.client.auth;
    try {
      if (_signUp) {
        await auth.signUp(
          email: _email.text.trim(),
          password: _password.text,
          data: {'country_code': _country},
        );
      } else {
        await auth.signInWithPassword(email: _email.text.trim(), password: _password.text);
      }
      if (mounted) Navigator.of(context).pop(true);
    } on AuthException catch (e) {
      setState(() => _error = e.message);
    } catch (_) {
      setState(() => _error = 'Erreur réseau');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(_signUp ? 'Créer un compte' : 'Connexion')),
        body: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: ListView(padding: const EdgeInsets.all(24), shrinkWrap: true, children: [
              TextField(controller: _email, keyboardType: TextInputType.emailAddress,
                  decoration: const InputDecoration(labelText: 'E-mail')),
              const SizedBox(height: 12),
              TextField(controller: _password, obscureText: true,
                  decoration: const InputDecoration(labelText: 'Mot de passe')),
              if (_signUp) ...[
                const SizedBox(height: 12),
                DropdownButtonFormField<String>(
                  initialValue: _country,
                  decoration: const InputDecoration(labelText: 'Pays'),
                  items: [
                    for (final e in countries.entries)
                      DropdownMenuItem(value: e.key, child: Text(e.value)),
                  ],
                  onChanged: (v) => setState(() => _country = v ?? _country),
                ),
              ],
              if (_error != null)
                Padding(padding: const EdgeInsets.only(top: 12),
                    child: Text(_error!, style: const TextStyle(color: Colors.redAccent))),
              const SizedBox(height: 20),
              FilledButton(onPressed: _busy ? null : _submit,
                  child: Text(_busy ? '...' : (_signUp ? 'Créer le compte' : 'Se connecter'))),
              TextButton(onPressed: () => setState(() => _signUp = !_signUp),
                  child: Text(_signUp ? 'J’ai déjà un compte' : 'Créer un compte')),
            ]),
          ),
        ),
      );
}
