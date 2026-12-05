import 'dart:math';
import 'package:shared_preferences/shared_preferences.dart';

/// Identifiant anonyme et stable de l'installation (sert à la limite d'appareils Premium).
/// Aucune donnée personnelle ; en cas d'échec de stockage, un identifiant de session est utilisé.
Future<String> loadDeviceId() async {
  String fresh() {
    final r = Random.secure();
    return 'd${List.generate(24, (_) => r.nextInt(36).toRadixString(36)).join()}';
  }
  try {
    final p = await SharedPreferences.getInstance();
    return p.getString('device_id') ?? (fresh()..let((v) => p.setString('device_id', v)));
  } catch (_) {
    return fresh();
  }
}

extension on String {
  void let(void Function(String) f) => f(this);
}
