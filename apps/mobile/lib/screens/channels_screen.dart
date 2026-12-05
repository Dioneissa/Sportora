import 'package:flutter/material.dart';
import '../models/models.dart';
import '../services/api_client.dart';
import 'match_detail_screen.dart' show SourcePlayer;

/// Chaînes de sport gratuites diffusées par leurs éditeurs (liste blanche tenue côté serveur).
class ChannelsScreen extends StatefulWidget {
  final ApiClient api;
  const ChannelsScreen({super.key, required this.api});
  @override
  State<ChannelsScreen> createState() => _ChannelsScreenState();
}

class _ChannelsScreenState extends State<ChannelsScreen> {
  late Future<List<LiveChannel>> _future = widget.api.channels();

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Chaînes en direct')),
        body: FutureBuilder<List<LiveChannel>>(
          future: _future,
          builder: (context, snap) {
            if (snap.connectionState != ConnectionState.done) {
              return const Center(child: CircularProgressIndicator());
            }
            if (snap.hasError) {
              return Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
                Text('${snap.error}'), const SizedBox(height: 8),
                FilledButton(
                    onPressed: () => setState(() => _future = widget.api.channels()),
                    child: const Text('Réessayer')),
              ]));
            }
            final list = snap.data!;
            if (list.isEmpty) return const Center(child: Text('Aucune chaîne disponible pour le moment'));
            return ListView(children: [
              const Padding(
                padding: EdgeInsets.all(16),
                child: Text('Chaînes gratuites diffusées par leurs éditeurs. La disponibilité peut dépendre de votre pays.',
                    style: TextStyle(fontSize: 12)),
              ),
              for (final c in list)
                ListTile(
                  leading: const Icon(Icons.live_tv),
                  title: Text(c.name),
                  subtitle: Text(c.country ?? ''),
                  onTap: () => Navigator.of(context)
                      .push(MaterialPageRoute(builder: (_) => ChannelPlayerScreen(channel: c))),
                ),
            ]);
          },
        ),
      );
}

class ChannelPlayerScreen extends StatelessWidget {
  final LiveChannel channel;
  const ChannelPlayerScreen({super.key, required this.channel});
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(channel.name)),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          SourcePlayer(sources: [StreamSource(id: channel.id, protocol: 'hls', url: channel.url)]),
        ]),
      );
}
