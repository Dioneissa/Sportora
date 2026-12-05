import 'package:flutter/material.dart';
import '../theme.dart';

/// État « donnée non fournie » : jamais une valeur par défaut déguisée en donnée.
class Unavailable extends StatelessWidget {
  final String text;
  const Unavailable(this.text, {super.key});
  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.info_outline, color: AppColors.muted),
            const SizedBox(height: 8),
            Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
          ]),
        ),
      );
}

/// Source et dernière mise à jour d'une donnée.
class SourceFooter extends StatelessWidget {
  final String? source;
  final String? fetchedAt;
  final bool stale;
  const SourceFooter({super.key, this.source, this.fetchedAt, this.stale = false});
  @override
  Widget build(BuildContext context) {
    final t = fetchedAt == null ? null : DateTime.tryParse(fetchedAt!)?.toLocal();
    final hm = t == null ? '' : ' · mis à jour ${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
      child: Text('Source : ${source ?? 'inconnue'}$hm${stale ? ' · ancienne donnée (source injoignable)' : ''}',
          textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
    );
  }
}

/// Charge une enveloppe de l'API et affiche chargement / erreur / indisponible / contenu.
class EnvelopeView extends StatefulWidget {
  final Future<Map<String, dynamic>> Function() load;
  final String unavailableText;
  final Widget Function(BuildContext, Map<String, dynamic> env) builder;
  const EnvelopeView({super.key, required this.load, required this.unavailableText, required this.builder});
  @override
  State<EnvelopeView> createState() => _EnvelopeViewState();
}

class _EnvelopeViewState extends State<EnvelopeView> {
  late Future<Map<String, dynamic>> _f = widget.load();
  @override
  Widget build(BuildContext context) => FutureBuilder<Map<String, dynamic>>(
        future: _f,
        builder: (context, s) {
          if (s.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
          if (s.hasError) {
            return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
              Text('${s.error}'), const SizedBox(height: 8),
              FilledButton(onPressed: () => setState(() => _f = widget.load()), child: const Text('Réessayer')),
            ]));
          }
          final env = s.data!;
          if (env['state'] == 'error' && env['data'] == null && ((env['groups'] as List?)?.isEmpty ?? true)) {
            return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
              const Text('La source de données ne répond pas.'), const SizedBox(height: 8),
              FilledButton(onPressed: () => setState(() => _f = widget.load()), child: const Text('Réessayer')),
            ]));
          }
          return widget.builder(context, env);
        },
      );
}
