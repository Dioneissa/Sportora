import 'package:flutter/foundation.dart';
import 'diagnosis.dart';

enum FailoverAction { retrySame, nextSource, giveUp }

/// Politique de reprise : une coupure en cours de lecture est retentée sur la même source (reconnexion, jeton renouvelé),
/// puis on passe à la source suivante par ordre de priorité ; quand il n'en reste plus, on abandonne proprement.
/// Un échec dès l'ouverture ne se retente pas : la source est écartée tout de suite (pas d'attente inutile).
class Failover {
  final int count;
  final int maxRetries;
  int index = 0;
  int _retries = 0;
  Failover(this.count, {this.maxRetries = 2});

  int get retries => _retries;
  void select(int i) { if (i != index) _retries = 0; index = i; }
  void onSuccess() => _retries = 0;

  /// [diagnosis] : cause rapportée par le relais. Un refus définitif du fournisseur n'est jamais retenté sur la même source.
  FailoverAction onFailure({required bool duringPlayback, Diagnosis? diagnosis}) {
    if (duringPlayback && !(diagnosis?.isDefinitive ?? false) && _retries < maxRetries) { _retries++; return FailoverAction.retrySame; }
    if (index + 1 < count) { index++; _retries = 0; return FailoverAction.nextSource; }
    return FailoverAction.giveUp;
  }

  /// Attente avant la n-ième reconnexion (1 s, 3 s, 6 s…).
  Duration get backoff => Duration(seconds: const [1, 3, 6][(_retries - 1).clamp(0, 2)]);

  /// Même attente, mais plus longue quand le fournisseur limite le débit (HTTP 429).
  Duration backoffFor(Diagnosis? diagnosis) => diagnosis?.isRateLimited ?? false ? Duration(seconds: 10 * _retries.clamp(1, 3)) : backoff;
}

/// Formats que la plateforme sait réellement lire. Le DRM n'est pas pris en charge : jamais contourné, la source est écartée.
bool protocolSupported(String protocol, {String? drm, bool isWeb = kIsWeb, TargetPlatform? platform}) {
  if (drm != null && drm.isNotEmpty) return false;
  switch (protocol) {
    case 'hls':
    case 'progressive': // film / épisode : fichier MP4, MKV ou TS lu tel quel (l'API renvoie ce type pour la VOD)
      return true;
    case 'dash': // lecteur natif Android (ExoPlayer) seulement ; pas le web ni iOS avec le lecteur actuel
      return !isWeb && (platform ?? defaultTargetPlatform) == TargetPlatform.android;
    default:
      return false; // lien externe : ouvert chez le diffuseur, pas dans le lecteur
  }
}
