import 'package:flutter/material.dart';
import 'widgets/desktop_player_stub.dart' if (dart.library.io) 'widgets/desktop_player.dart' show initDesktopPlayer;
import 'package:supabase_flutter/supabase_flutter.dart';
import 'config.dart';
import 'device_id.dart';
import 'hardware_fingerprint.dart';
import 'device_session.dart';
import 'screens/shell.dart';
import 'services/api_client.dart';
import 'theme.dart';
import 'tv.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  initDesktopPlayer();
  if (Config.authEnabled) {
    await Supabase.initialize(url: Config.supabaseUrl, publishableKey: Config.supabaseAnonKey);
  }
  final api = ApiClient(
    baseUrl: Config.apiBase,
    deviceId: await loadDeviceId(),
    token: () => Config.authEnabled ? Supabase.instance.client.auth.currentSession?.accessToken : null,
  );
  api.fingerprint = await loadHardwareFingerprint();
  final session = DeviceSession(api);
  session.start(); // enregistrement + synchronisation de l'appareil, sans bloquer le démarrage
  runApp(SportoraApp(api: api, session: session, tv: await detectTelevision()));
}

class SportoraApp extends StatelessWidget {
  final ApiClient api;
  final DeviceSession? session;
  /// Télévision pilotée à la télécommande : focus renforcé et texte un peu plus grand (lecture à distance).
  final bool tv;
  const SportoraApp({super.key, required this.api, this.session, this.tv = false});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Sportora',
        debugShowCheckedModeBanner: false,
        theme: buildTheme(tv: tv),
        builder: tv ? (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(textScaler: const TextScaler.linear(1.15)), child: child!) : null,
        home: AppShell(api: api, session: session),
      );
}
