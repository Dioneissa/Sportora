import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'config.dart';
import 'device_id.dart';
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
  runApp(SportoraApp(api: api));
}

class SportoraApp extends StatelessWidget {
  final ApiClient api;
  const SportoraApp({super.key, required this.api});

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Sportora',
        debugShowCheckedModeBanner: false,
        theme: buildTheme(),
        home: AppShell(api: api),
      );
}
