import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'package:flutter/widgets.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'models/player.dart';
import 'services/api_client.dart';

/// Identité et synchronisation de l'appareil, indépendantes de tout compte client.
/// - Première ouverture : enregistrement auprès du serveur (clé secrète reçue UNE fois, gardée localement).
/// - Synchronisation à l'ouverture, au retour au premier plan, et en boucle espacée tant que le réseau est coupé
///   (reprise automatique à la reconnexion). Aucun service de notification push n'est utilisé.
/// Limite assumée : la clé est conservée dans SharedPreferences (non chiffré). Un stockage sécurisé du système serait préférable.
class DeviceSession extends ChangeNotifier with WidgetsBindingObserver {
  final ApiClient api;
  DeviceSession(this.api) { current = this; }

  /// Applique un état d'accès déjà relu par le serveur (après un test ou un paiement).
  void applyAccess(DeviceAccess a) { access = a; error = null; notifyListeners(); }

  /// Session de l'appareil, accessible depuis n'importe quel écran (fenêtre d'accès, onglet IPTV). Null dans les tests qui n'en ont pas besoin.
  static DeviceSession? current;
  /// Demande d'ouverture d'un onglet de la navigation principale (ex. 5 = IPTV après un test ou un paiement).
  final ValueNotifier<int?> requestTab = ValueNotifier<int?>(null);

  DeviceAccess? access;
  String? error;
  bool busy = false;
  String? get activationCode => access != null ? access!.activationCode : _code;   // une fois l'accès connu, seul le code du serveur compte (masqué après activation)
  String? _code;
  Timer? _retry;
  int _failures = 0;
  DateTime? _lastSync;

  static const _kSecret = 'device_secret', _kCode = 'device_code';

  Future<void> start() async {
    WidgetsBinding.instance.addObserver(this);
    final p = await SharedPreferences.getInstance();
    api.deviceSecret = p.getString(_kSecret);
    _code = p.getString(_kCode);
    await sync();
  }

  @override
  void dispose() { WidgetsBinding.instance.removeObserver(this); _retry?.cancel(); super.dispose(); }

  /// Retour au premier plan : relit l'état réel (évite de rafraîchir plus d'une fois toutes les 20 s).
  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.resumed && (_lastSync == null || DateTime.now().difference(_lastSync!) > const Duration(seconds: 20))) { sync(); }
  }

  Future<void> _register() async {
    final r = await api.deviceRegister(platform: api.platformName);
    api.deviceSecret = r.secret;
    _code = r.code;
    final p = await SharedPreferences.getInstance();
    await p.setString(_kSecret, r.secret);
    if (r.code != null) await p.setString(_kCode, r.code!);
  }

  Future<void> sync() async {
    if (busy) return;
    busy = true;
    try {
      if (api.deviceSecret == null) await _register();
      access = await api.deviceSync();
      error = null; _failures = 0; _retry?.cancel(); _lastSync = DateTime.now();
    } on ApiException catch (e) {
      // Appareil connu du serveur mais clé perdue : on ne peut pas la récupérer. On le dit clairement.
      error = e.status == 401 ? "Cet appareil n'est plus reconnu par le serveur. Contactez l'assistance." : e.status == 409 ? "Cet appareil est déjà enregistré mais sa clé locale est perdue. Contactez l'assistance." : e.message;
      if (e.status == null) _scheduleRetry();
    } catch (_) {
      error = 'Impossible de joindre le serveur';
      _scheduleRetry();
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  /// Reprise espacée (20 s, 40 s, … 5 min) tant que le serveur est injoignable : couvre la reconnexion à Internet.
  void _scheduleRetry() {
    _retry?.cancel();
    _failures++;
    final secs = min(300, 20 * _failures);
    _retry = Timer(Duration(seconds: secs), sync);
  }

  /// « Obtenir mon test » : le serveur décide (une seule fois par appareil).
  Future<void> getTrial() async {
    if (busy) return;
    busy = true; notifyListeners();
    try {
      if (api.deviceSecret == null) await _register();
      access = await api.deviceTrial();
      error = null;
    } on ApiException catch (e) { error = e.message; } catch (_) { error = 'Impossible de joindre le serveur'; }
    finally { busy = false; notifyListeners(); }
  }

  /// Exposé pour les tests : état local sérialisable.
  String debugJson() => jsonEncode({'code': _code, 'status': access?.status});
}
