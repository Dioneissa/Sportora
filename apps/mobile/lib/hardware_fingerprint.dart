import 'package:android_id/android_id.dart';
import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';

/// Identifiant persistant du MATÉRIEL, qui survit à une réinstallation de l'application (contrairement au Device ID local).
/// Le serveur n'en garde qu'un HMAC : il sert uniquement à lier l'historique d'essai gratuit à l'appareil physique.
/// - Windows : identifiant machine Windows (device_info_plus). Vide sur certaines installations durcies → aucune empreinte.
/// - Android / Android TV : ANDROID_ID (propre à la clé de signature de l'app ; change après réinitialisation d'usine).
/// - iOS : identifierForVendor. LIMITE : il change si toutes les apps de l'éditeur sont désinstallées, donc une réinstallation seule peut le renouveler.
///   Un stockage Trousseau (flutter_secure_storage) ou Apple DeviceCheck serait plus fiable, mais flutter_secure_storage exige les composants ATL de Visual Studio
///   pour compiler la version Windows ; à reprendre avec un Mac pour valider.
/// - Web et autres : aucune (aucun identifiant fiable). Le serveur n'accorde alors pas d'essai automatique au navigateur.
/// Jamais d'adresse MAC. Toute erreur → null (l'appareil est alors traité sans empreinte).
Future<String?> loadHardwareFingerprint() async {
  if (kIsWeb) return null;
  try {
    switch (defaultTargetPlatform) {
      case TargetPlatform.windows:
        final id = (await DeviceInfoPlugin().windowsInfo).deviceId.trim();
        return id.isEmpty ? null : 'win:$id';
      case TargetPlatform.android:
        final id = (await const AndroidId().getId())?.trim();
        return id == null || id.isEmpty ? null : 'and:$id';
      case TargetPlatform.iOS:
        final id = (await DeviceInfoPlugin().iosInfo).identifierForVendor?.trim();
        return id == null || id.isEmpty ? null : 'ios:$id';
      default:
        return null;
    }
  } catch (_) {
    return null;
  }
}
