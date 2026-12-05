/// Configuration injectée au build : flutter run --dart-define=API_BASE_URL=... 
/// Seule la clé PUBLIQUE (anon/publishable) de Supabase est autorisée ici. Jamais la clé secrète.
class Config {
  static const apiBase =
      String.fromEnvironment('API_BASE_URL', defaultValue: 'http://localhost:3000/v1');
  static const supabaseUrl = String.fromEnvironment('SUPABASE_URL');
  static const supabaseAnonKey = String.fromEnvironment('SUPABASE_ANON_KEY');
  static bool get authEnabled => supabaseUrl.isNotEmpty && supabaseAnonKey.isNotEmpty;
}
