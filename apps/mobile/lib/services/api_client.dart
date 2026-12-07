import 'dart:convert';
import 'package:flutter/foundation.dart' show defaultTargetPlatform, kIsWeb;
import 'package:http/http.dart' as http;
import '../models/access.dart';
import '../models/models.dart';
import '../models/player.dart';
import '../models/tv.dart';

class ApiException implements Exception {
  final int? status;
  final String message;
  /// Motif métier d'un refus (ex. plan, territory, expired, no_license) et état de connexion, quand le serveur les donne.
  final String? reason;
  final bool? loggedIn;
  ApiException(this.message, [this.status, this.reason, this.loggedIn]);
  bool get unauthorized => status == 401;
  @override
  String toString() => message;
}

typedef TokenProvider = String? Function();

class ApiClient {
  final String baseUrl;
  final http.Client _http;
  final TokenProvider _token;
  /// Identifiant anonyme de cet appareil (limite d'appareils Premium).
  final String? deviceId;
  /// Clé secrète de l'appareil (reçue une fois à l'enregistrement) : prouve que la requête vient bien de cet appareil.
  String? deviceSecret;
  String get platformName => kIsWeb ? 'web' : defaultTargetPlatform.name;   // le navigateur n'a pas d'identifiant matériel : le serveur n'y accorde pas d'essai automatique
  /// Empreinte matérielle (voir hardware_fingerprint.dart), envoyée à l'enregistrement et, pour les anciennes installations, en en-tête.
  String? fingerprint;

  ApiClient({required this.baseUrl, http.Client? client, TokenProvider? token, this.deviceId})
      : _http = client ?? http.Client(),
        _token = token ?? (() => null);

  Future<dynamic> _get(String path, [Map<String, String>? query]) => _send('GET', path, query);

  /// Requête authentifiée si un jeton existe. [body] est envoyé en JSON (PUT/POST).
  Future<dynamic> _send(String method, String path, [Map<String, String>? query, Object? body]) async {
    final uri = Uri.parse('$baseUrl$path').replace(queryParameters: query);
    final t = _token();
    try {
      final req = http.Request(method, uri)
        ..headers.addAll({'Authorization': ?(t == null ? null : 'Bearer $t'), 'X-Device-Id': ?deviceId, 'X-Device-Secret': ?deviceSecret, 'X-Device-Platform': defaultTargetPlatform.name, 'X-Device-Fingerprint': ?fingerprint, if (body != null) 'Content-Type': 'application/json'});
      if (body != null) req.body = jsonEncode(body);
      final res = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 15)));
      if (res.statusCode == 200 || res.statusCode == 201) return jsonDecode(utf8.decode(res.bodyBytes));
      // Messages métier explicites (limite d'appareils, paiement indisponible…) ; sinon message générique.
      String? msg, reason; bool? loggedIn;
      if ({400, 403, 404, 409, 503}.contains(res.statusCode)) {
        try {
          final m = jsonDecode(utf8.decode(res.bodyBytes));
          if (m is Map && m['message'] is String) msg = m['message'] as String;
          if (m is Map && m['reason'] is String) reason = m['reason'] as String;
          if (m is Map && m['loggedIn'] is bool) loggedIn = m['loggedIn'] as bool;
        } catch (_) {}
      }
      throw ApiException(
          res.statusCode == 401 ? 'Connexion requise' : (msg ?? 'Erreur serveur (${res.statusCode})'),
          res.statusCode, reason, loggedIn);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw ApiException('Impossible de joindre le serveur');
    }
  }

  // ---------- Lecteur IPTV (appareil activé) ----------
  Future<({String secret, String? code})> deviceRegister({String? platform}) async {
    final r = Map<String, dynamic>.from(await _send('POST', '/device/register', null, {'deviceId': deviceId, 'platform': ?platform, 'fingerprint': ?fingerprint}) as Map);
    return (secret: r['deviceSecret'] as String, code: r['activationCode'] as String?);
  }

  Future<DeviceAccess> deviceSync() async => DeviceAccess.fromJson(Map<String, dynamic>.from(await _get('/device/sync') as Map));

  Future<DeviceAccess> deviceTrial() async => DeviceAccess.fromJson(Map<String, dynamic>.from(await _send('POST', '/device/trial', null, {}) as Map));

  Future<DeviceOffers> deviceOffers() async => DeviceOffers.fromJson(Map<String, dynamic>.from(await _get('/device/offers') as Map));

  /// Choix d'une offre : crée un paiement en attente (le prix vient du serveur). L'accès n'est ouvert qu'après confirmation du paiement.
  Future<PaymentStart> deviceCheckout(String offerCode) async {
    final r = Map<String, dynamic>.from(await _send('POST', '/device/checkout', null, {'offerCode': offerCode}) as Map);
    return PaymentStart(paymentId: r['paymentId'] as String, offer: (r['offer'] ?? '') as String, amountCents: (r['amountCents'] as num?)?.toInt() ?? 0, currency: (r['currency'] ?? '') as String, test: r['test'] == true);
  }

  /// Paiement de TEST (aucun argent) : disponible seulement quand le serveur est en mode simulé. Renvoie l'état d'accès relu après confirmation.
  Future<({String status, DeviceAccess access})> deviceSimulate(String paymentId, bool success) async {
    final r = Map<String, dynamic>.from(await _send('POST', '/device/payments/$paymentId/simulate', null, {'outcome': success ? 'success' : 'failure'}) as Map);
    return (status: (r['status'] ?? '') as String, access: DeviceAccess.fromJson(Map<String, dynamic>.from(r['access'] as Map)));
  }

  Future<List<PlayerCategory>> playerCategories(String type) async =>
      ((await _get('/player/categories', {'type': type})) as List).map((e) => PlayerCategory.fromJson(Map<String, dynamic>.from(e as Map))).toList();

  Future<PlayerPage> playerItems(String type, {String? category, String? q, int page = 1}) async =>
      PlayerPage.fromJson(Map<String, dynamic>.from(await _get('/player/items', {'type': type, 'page': '$page', 'pageSize': '60', 'category': ?category, if (q != null && q.trim().isNotEmpty) 'q': q.trim()}) as Map));

  Future<PlayerSeries> playerSeries(String id) async => PlayerSeries.fromJson(Map<String, dynamic>.from(await _get('/player/series/$id') as Map));

  /// Programme TV ; liste vide si le fournisseur n'en donne pas (jamais inventé).
  Future<List<EpgProgram>> playerEpg(String streamId) async {
    final r = Map<String, dynamic>.from(await _get('/player/epg/$streamId') as Map);
    if (r['available'] != true) return const [];
    DateTime? d(Object? v) => v is String ? DateTime.tryParse(v)?.toLocal() : null;
    return ((r['programs'] ?? const []) as List).map((e) { final m = Map<String, dynamic>.from(e as Map); return EpgProgram(title: (m['title'] ?? '') as String, description: m['description'] as String?, start: d(m['start']), end: d(m['end'])); }).toList();
  }

  /// URL de lecture temporaire fournie par le serveur (jamais d'identifiants du fournisseur côté application).
  Future<PlayStart> playerPlay(String type, String id, {String? seriesId}) async {
    final r = Map<String, dynamic>.from(await _send('POST', '/player/play', null, {'type': type, 'id': id, 'seriesId': ?seriesId}) as Map);
    final h = r['headers'];
    return PlayStart(r['playUrl'] as String, (r['protocol'] ?? 'hls') as String,
        headers: h is Map ? {for (final e in h.entries) if (e.value is String) e.key.toString(): e.value as String} : const {});
  }

  Future<List<Sport>> sports() async =>
      ((await _get('/sports')) as List).map((e) => Sport.fromJson(e)).toList();

  Future<List<MatchItem>> matches({String? sport, String? status, String? competition, String? team}) async {
    final data = await _get('/matches', {
      'sport': ?sport,
      'status': ?status,
      'competition': ?competition,
      'team': ?team,
    });
    return (data as List).map((e) => MatchItem.fromJson(e)).toList();
  }

  Future<List<LiveChannel>> channels({String? country}) async =>
      ((await _get('/channels', {'country': ?country})) as List).map((e) => LiveChannel.fromJson(e)).toList();

  // ---------- Chaînes TV ----------
  /// Catalogue visible par ce visiteur (le serveur filtre droits, pays et abonnement).
  Future<List<TvChannel>> tvChannels({String? q, String? country, String? language, String? category, bool live = false, bool favorites = false}) async =>
      ((await _get('/tv/channels', {
        if (q != null && q.trim().isNotEmpty) 'q': q.trim(),
        'country': ?country, 'language': ?language, 'category': ?category,
        if (live) 'live': '1',
        if (favorites) 'favorites': '1',
      })) as List).map((e) => TvChannel.fromJson(Map<String, dynamic>.from(e as Map))).toList();

  Future<TvChannelPage> tvChannel(String id) async => TvChannelPage.fromJson(Map<String, dynamic>.from(await _get('/tv/channels/$id') as Map));

  /// Sources lisibles par priorité. Refus : ApiException 403 avec `reason` (plan, territory, expired, no_license…).
  Future<TvPlay> tvPlay(String channelId, {String? matchId}) async =>
      TvPlay.fromJson(Map<String, dynamic>.from(await _send('POST', '/tv/channels/$channelId/play', null, {'matchId': ?matchId}) as Map));

  Future<List<MatchChannel>> tvMatchChannels(String matchId) async =>
      ((await _get('/tv/matches/$matchId/channels')) as List).map((e) => MatchChannel.fromJson(Map<String, dynamic>.from(e as Map))).toList();

  Future<void> tvSetFavorite(String channelId, bool on) => on ? _send('POST', '/tv/favorites/$channelId', null, {}) : _send('DELETE', '/tv/favorites/$channelId');

  Future<List<TvChannel>> tvHistory() async =>
      ((await _get('/tv/history')) as List).map((e) => TvChannel.fromJson(Map<String, dynamic>.from(e as Map))).toList();

  /// Signale une erreur de lecture (best effort : un échec du signalement ne gêne jamais la lecture).
  Future<void> tvReportError({String? channelId, String? sourceId, String? matchId, required String code, String? message}) async {
    try {
      await _send('POST', '/tv/playback-errors', null, {'channelId': ?channelId, 'sourceId': ?sourceId, 'matchId': ?matchId, 'code': code, if (message != null) 'message': message.length > 300 ? message.substring(0, 300) : message});
    } catch (_) {}
  }

  Future<SearchResults> search(String q) async =>
      SearchResults.fromJson((await _get('/search', {'q': q})) as Map<String, dynamic>);

  Future<List<PopularCompetition>> popularCompetitions() async =>
      ((await _get('/competitions/popular')) as List).map((e) => PopularCompetition.fromJson(e)).toList();

  /// Favoris détaillés (noms + prochain match). Exige une connexion (401 sinon).
  Future<Favorites> favorites() async =>
      Favorites.fromJson((await _get('/me/favorites/details')) as Map<String, dynamic>);

  /// Identifiants suivis, par type : {'team': {...}, 'competition': {...}, 'sport': {...}}.
  Future<Map<String, Set<String>>> favoriteIds() async {
    final out = <String, Set<String>>{'team': {}, 'competition': {}, 'sport': {}};
    for (final f in (await _get('/me/favorites')) as List) {
      (out[(f as Map<String, dynamic>)['kind']] ??= {}).add(f['ref_id'] as String);
    }
    return out;
  }

  Future<void> setFavorite(String kind, String refId, bool on) => on
      ? _send('PUT', '/me/favorites', null, {'kind': kind, 'refId': refId})
      : _send('DELETE', '/me/favorites/$kind/$refId');

  Future<StreamInfo> streams(String matchId) async =>
      StreamInfo.fromJson(await _get('/matches/$matchId/streams'));

  /// Enveloppe {state: ok|unavailable|error, source, fetchedAt, data} — l'absence de donnée est un état, pas une valeur par défaut.
  Future<Map<String, dynamic>> matchDetails(String matchId) async =>
      Map<String, dynamic>.from(await _get('/matches/$matchId/details') as Map);

  Future<Map<String, dynamic>> standings(String competitionId, {String scope = 'overall'}) async =>
      Map<String, dynamic>.from(await _get('/competitions/$competitionId/standings', {'scope': scope}) as Map);

  Future<List<Map<String, dynamic>>> competitionTeams(String competitionId) async =>
      ((await _get('/competitions/$competitionId/teams')) as List).map((e) => Map<String, dynamic>.from(e as Map)).toList();

  Future<Map<String, dynamic>> scorers(String competitionId) async =>
      Map<String, dynamic>.from(await _get('/competitions/$competitionId/scorers') as Map);

  Future<Map<String, dynamic>> squad(String teamId) async =>
      Map<String, dynamic>.from(await _get('/teams/$teamId/squad') as Map);

  Future<Map<String, dynamic>> player(String playerId) async =>
      Map<String, dynamic>.from(await _get('/players/$playerId') as Map);

  /// Résumés vidéo d'un match (liens externes ; jamais un direct).
  Future<Map<String, dynamic>> matchVideos(String matchId) async =>
      Map<String, dynamic>.from(await _get('/matches/$matchId/videos') as Map);

  /// Matchs d'un jour calendaire local ([date] = AAAA-MM-JJ) ; [tz] = décalage UTC de l'appareil.
  Future<List<MatchItem>> schedule(DateTime date) async {
    final off = date.timeZoneOffset;
    final sign = off.isNegative ? '-' : '+';
    final a = off.abs();
    final tz = '$sign${a.inHours}:${(a.inMinutes % 60).toString().padLeft(2, '0')}';
    final d = '${date.year}-${date.month.toString().padLeft(2, '0')}-${date.day.toString().padLeft(2, '0')}';
    return ((await _get('/schedule', {'date': d, 'tz': tz})) as List).map((e) => MatchItem.fromJson(e)).toList();
  }

  // ---------- Premium ----------
  /// {paymentsMode: simulated|off, plans: [...]} — offres actives et tarifées uniquement.
  Future<({String paymentsMode, List<PlanOffer> plans})> plans() async {
    final j = Map<String, dynamic>.from(await _get('/plans') as Map);
    return (paymentsMode: (j['paymentsMode'] ?? 'off') as String,
        plans: ((j['plans'] ?? const []) as List).map((e) => PlanOffer.fromJson(Map<String, dynamic>.from(e as Map))).toList());
  }

  /// État d'accès (essai, abonnement, suspension) décidé par le serveur ; démarre l'essai automatique s'il est dû.
  /// Renvoie null pour un visiteur non connecté ou si le serveur est injoignable : l'interface n'affiche alors rien.
  Future<AccessInfo?> access() async {
    try {
      final j = await _get('/me/access');
      return j is Map ? AccessInfo.fromJson(Map<String, dynamic>.from(j)) : null;
    } catch (_) {
      return null; // visiteur, serveur injoignable ou réponse inattendue : aucun bandeau, rien d'inventé
    }
  }

  /// L'essai gratuit est-il proposé (réglage administrateur) ? Public : aussi pour un visiteur. En cas d'erreur : non proposé.
  Future<bool> trialOffered() async {
    try {
      final j = await _get('/trial/offer');
      return j is Map && j['offered'] == true;
    } catch (_) {
      return false;
    }
  }

  /// « Obtenir mon test gratuit » : le serveur vérifie l'éligibilité, crée l'essai, fixe les dates et ouvre les droits.
  /// Renvoie l'état réel du compte ; `trialDenied` porte la raison d'un refus.
  Future<AccessInfo> claimTrial() async =>
      AccessInfo.fromJson(Map<String, dynamic>.from(await _send('POST', '/me/trial', null, {}) as Map));

  Future<Map<String, dynamic>> subscription() async => Map<String, dynamic>.from(await _get('/me/subscription') as Map);
  Future<void> cancelSubscription() => _send('POST', '/me/subscription/cancel', null, {});
  Future<void> resumeSubscription() => _send('POST', '/me/subscription/resume', null, {});
  Future<Map<String, dynamic>> devices() async => Map<String, dynamic>.from(await _get('/me/devices') as Map);
  Future<void> removeDevice(String id) => _send('DELETE', '/me/devices/$id');

  /// Crée un paiement en attente ; le montant est celui de la base, pas du client.
  Future<Map<String, dynamic>> checkout(String planCode) async =>
      Map<String, dynamic>.from(await _send('POST', '/me/checkout', null, {'planCode': planCode}) as Map);
  /// Paiement de TEST (mode simulé du backend uniquement).
  Future<Map<String, dynamic>> simulatePayment(String paymentId, {required bool success}) async =>
      Map<String, dynamic>.from(await _send('POST', '/me/payments/$paymentId/simulate', null, {'outcome': success ? 'success' : 'failure'}) as Map);
  /// État du paiement tel que connu du backend : seule source de vérité de l'activation.
  Future<Map<String, dynamic>> paymentStatus(String paymentId) async => Map<String, dynamic>.from(await _get('/me/payments/$paymentId') as Map);
}
