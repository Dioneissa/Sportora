import 'package:flutter/material.dart';
import '../config.dart';
import '../models/tv.dart';
import '../services/api_client.dart';
import '../theme.dart';
import '../widgets/data_states.dart';
import '../widgets/match_card.dart';
import 'login_screen.dart';
import 'match_detail_screen.dart';
import 'premium_screen.dart';
import 'tv_player_screen.dart';

/// Page d'une chaîne : informations, accès, « Regarder en direct », matchs en cours, à venir et passés (heure locale).
class TvChannelScreen extends StatefulWidget {
  final ApiClient api;
  final TvChannel channel;
  const TvChannelScreen({super.key, required this.api, required this.channel});
  @override
  State<TvChannelScreen> createState() => _TvChannelScreenState();
}

class _TvChannelScreenState extends State<TvChannelScreen> {
  late Future<TvChannelPage> _f = widget.api.tvChannel(widget.channel.id);
  bool? _fav; // état local après un clic, sans attendre un rechargement

  void _reload() => setState(() { _fav = null; _f = widget.api.tvChannel(widget.channel.id); });

  Future<void> _toggleFav(bool current) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await widget.api.tvSetFavorite(widget.channel.id, !current);
      if (mounted) setState(() => _fav = !current);
    } on ApiException catch (e) {
      messenger.showSnackBar(SnackBar(
        content: Text(e.unauthorized ? 'Connectez-vous pour utiliser les favoris.' : e.message),
        action: e.unauthorized && Config.authEnabled
            ? SnackBarAction(label: 'Se connecter', onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const LoginScreen())))
            : null,
      ));
    }
  }

  void _watch() => Navigator.of(context).push(MaterialPageRoute(builder: (_) => TvPlayerScreen(api: widget.api, channelId: widget.channel.id, title: widget.channel.name)));

  @override
  Widget build(BuildContext context) => FutureBuilder<TvChannelPage>(
        future: _f,
        builder: (context, snap) {
          final page = snap.data;
          final fav = _fav ?? page?.channel.favorite ?? widget.channel.favorite;
          return Scaffold(
            appBar: AppBar(
              title: Text(widget.channel.name),
              actions: [IconButton(tooltip: fav ? 'Retirer des favoris' : 'Ajouter aux favoris', icon: Icon(fav ? Icons.favorite : Icons.favorite_border, color: fav ? AppColors.accent : null), onPressed: () => _toggleFav(fav))],
            ),
            body: () {
              if (snap.connectionState != ConnectionState.done) return const Center(child: CircularProgressIndicator());
              if (snap.hasError) {
                return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text('${snap.error}'), const SizedBox(height: 8), FilledButton(onPressed: _reload, child: const Text('Réessayer')),
                ]));
              }
              return _content(page!);
            }(),
          );
        },
      );

  Widget _content(TvChannelPage p) {
    final c = p.channel.name.isEmpty ? widget.channel : p.channel;
    final info = <String>[
      if (c.country != null) c.country!,
      ...c.languages.map(languageLabel),
      if (c.category != null) categoryLabel(c.category),
    ];
    final empty = p.now.isEmpty && p.upcoming.isEmpty && p.past.isEmpty;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Row(children: [
        Crest(name: c.name, logoUrl: c.logoUrl, size: 64),
        const SizedBox(width: 14),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(c.name, style: display(26)),
          if (info.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(info.join(' · '), style: const TextStyle(color: AppColors.muted))),
        ])),
      ]),
      if ((c.description ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 12), child: Text(c.description!)),
      const SizedBox(height: 16),
      _access(p, c),
      const SizedBox(height: 20),
      if (p.access.available) ...[
        if (p.now.isNotEmpty) _section('En ce moment', p.now, live: true),
        if (p.upcoming.isNotEmpty) _section('Prochaines diffusions', p.upcoming),
        if (p.past.isNotEmpty) _section('Matchs précédents', p.past),
        if (empty) const Padding(padding: EdgeInsets.symmetric(vertical: 16), child: Unavailable('Aucune diffusion programmée pour cette chaîne pour le moment.')),
      ],
    ]);
  }

  /// Bouton « Regarder en direct » seulement si le serveur confirme l'accès ; sinon le motif exact (jamais une fausse disponibilité).
  Widget _access(TvChannelPage p, TvChannel c) {
    if (p.access.available) {
      return FilledButton.icon(icon: const Icon(Icons.play_arrow), label: const Text('Regarder en direct'), onPressed: _watch);
    }
    if (p.access.locked) {
      return Card(child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const Row(children: [Icon(Icons.lock_outline, color: AppColors.accent), SizedBox(width: 10), Expanded(child: Text('Cette chaîne est réservée aux abonnés.'))]),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: () async {
              final ok = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api, reason: c.name)));
              if (ok == true && mounted) _reload();
            },
            child: const Text('Voir les offres'),
          ),
        ]),
      ));
    }
    return Card(child: Padding(padding: const EdgeInsets.all(16), child: Row(children: [
      const Icon(Icons.block, color: AppColors.muted), const SizedBox(width: 10),
      Expanded(child: Text(p.access.message ?? "Cette chaîne n'est pas disponible pour le moment.")),
    ])));
  }

  Widget _section(String title, List<TvScheduleItem> items, {bool live = false}) => Padding(
        padding: const EdgeInsets.only(bottom: 16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(title.toUpperCase(), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, letterSpacing: 0.6, color: AppColors.muted))),
          for (final s in items)
            Card(
              clipBehavior: Clip.antiAlias,
              child: ListTile(
                focusColor: AppColors.accent.withValues(alpha: 0.18),
                leading: Icon(live ? Icons.sensors : Icons.schedule, color: live ? AppColors.live : AppColors.muted),
                title: Text('${s.homeName} – ${s.awayName}'),
                subtitle: Text('${s.competition}${s.competition.isEmpty ? '' : ' · '}${formatKickoff(s.startsAt)}'),
                trailing: s.homeScore != null && s.awayScore != null ? Text('${s.homeScore}–${s.awayScore}', style: const TextStyle(fontWeight: FontWeight.w700)) : const Icon(Icons.chevron_right),
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => MatchDetailScreen(match: s.toMatchItem(), api: widget.api))),
              ),
            ),
        ]),
      );
}
