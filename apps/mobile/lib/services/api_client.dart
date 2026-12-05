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

  ApiClient({required this.baseUrl, http.Client? client, TokenProvider? token})
      : _http = client ?? http.Client(),
        _token = token ?? (() => null);

  Future<dynamic> _get(String path, [Map<String, String>? query]) async {
    final uri = Uri.parse('$baseUrl$path').replace(queryParameters: query);
    final t = _token();
    try {
      final res = await _http
          .get(uri, headers: {'Authorization': ?(t == null ? null : 'Bearer $t')})
          .timeout(const Duration(seconds: 15));
      if (res.statusCode == 200) return jsonDecode(utf8.decode(res.bodyBytes));
      throw ApiException(
          res.statusCode == 401 ? 'Connexion requise' : 'Erreur serveur (${res.statusCode})',
          res.statusCode);
    } on ApiException {
      rethrow;
    } catch (_) {
      throw ApiException('Impossible de joindre le serveur');
    }
  }

  Future<List<Sport>> sports() async =>
      ((await _get('/sports')) as List).map((e) => Sport.fromJson(e)).toList();

  Future<List<MatchItem>> matches({String? sport, String? status}) async {
    final data = await _get('/matches', {
      'sport': ?sport,
      'status': ?status,
    });
    return (data as List).map((e) => MatchItem.fromJson(e)).toList();
  }

  Future<List<LiveChannel>> channels({String? country}) async =>
      ((await _get('/channels', {'country': ?country})) as List).map((e) => LiveChannel.fromJson(e)).toList();

  Future<StreamInfo> streams(String matchId) async =>
      StreamInfo.fromJson(await _get('/matches/$matchId/streams'));
}
