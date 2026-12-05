import 'dart:convert';
import 'package:http/http.dart' as http;
import '../models/models.dart';

class ApiException implements Exception {
  final int? status;
  final String message;
  ApiException(this.message, [this.status]);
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
        ..headers.addAll({'Authorization': ?(t == null ? null : 'Bearer $t'), 'X-Device-Id': ?deviceId, if (body != null) 'Content-Type': 'application/json'});
      if (body != null) req.body = jsonEncode(body);
      final res = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 15)));
      if (res.statusCode == 200 || res.statusCode == 201) return jsonDecode(utf8.decode(res.bodyBytes));
      // Messages métier explicites (limite d'appareils, paiement indisponible…) ; sinon message générique.
      String? msg;
      if ({400, 403, 404, 503}.contains(res.statusCode)) {
        try { final m = jsonDecode(utf8.decode(res.bodyBytes)); if (m is Map && m['message'] is String) msg = m['message'] as String; } catch (_) {}
      }
      throw ApiException(
          res.statusCode == 401 ? 'Connexion requise' : (msg ?? 'Erreur serveur (${res.statusCode})'),
          res.statusCode);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw ApiException('Impossible de joindre le serveur');
    }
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
