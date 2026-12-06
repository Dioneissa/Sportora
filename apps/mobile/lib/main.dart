import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'config.dart';
import 'device_id.dart';
import 'device_session.dart';
import 'screens/shell.dart';
import 'services/api_client.dart';
import 'theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (Config.authEnabled) {
    await Supabase.initialize(url: Config.supabaseUrl, publishableKey: Config.supabaseAnonKey);
  }
  final api = ApiClient(
    baseUrl: Config.apiBase,
    deviceId: await loadDeviceId(),
    token: () => Config.authEnabled ? Supabase.instance.client.auth.currentSession?.accessToken : null,
  );
  final session = DeviceSession(api);
  session.start(); // enregistrement + synchronisation de l'appareil, sans bloquer le démarrage
  runApp(SportoraApp(api: api, session: session));
}

class SportoraApp extends StatelessWidget {
  final ApiClient api;
  final DeviceSession? session;
  const SportoraApp({super.key, required this.api, this.session});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Sportora',
        debugShowCheckedModeBanner: false,
        theme: buildTheme(),
        home: AppShell(api: api, session: session),
      );
}
