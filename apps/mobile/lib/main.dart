import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'config.dart';
import 'screens/home_screen.dart';
import 'services/api_client.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (Config.authEnabled) {
    await Supabase.initialize(url: Config.supabaseUrl, publishableKey: Config.supabaseAnonKey);
  }
  final api = ApiClient(
    baseUrl: Config.apiBase,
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
        theme: ThemeData(
          useMaterial3: true,
          brightness: Brightness.dark,
          colorSchemeSeed: const Color(0xFF00C853),
        ),
        home: HomeScreen(api: api),
      );
}
