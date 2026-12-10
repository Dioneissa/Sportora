import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';

/// Les fonctionnalités système d'un Android TV / Fire TV annoncent le mode Leanback.
bool hasLeanback(Iterable<String> systemFeatures) => systemFeatures.contains('android.software.leanback');

/// L'appareil est-il une télévision pilotée à la télécommande ? Toute erreur → false (interface tactile habituelle).
Future<bool> detectTelevision() async {
  if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return false;
  try {
    return hasLeanback((await DeviceInfoPlugin().androidInfo).systemFeatures);
  } catch (_) {
    return false;
  }
}
