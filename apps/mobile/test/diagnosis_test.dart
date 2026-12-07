import 'package:flutter_test/flutter_test.dart';
import 'package:sportora/services/diagnosis.dart';

void main() {
  group('Diagnostic des échecs de lecture', () {
    test('refus HTTP du fournisseur : code conservé et message dédié', () {
      final d = Diagnosis.parse('provider_refused:456')!;
      expect(d.code, 'http_456');
      expect(d.httpStatus, 456);
      expect(d.message, contains('HTTP 456'));
      expect(Diagnosis.parse('provider_refused:429')!.message, contains('429'));
      expect(Diagnosis.parse('provider_refused:503')!.code, 'http_5xx');
      expect(Diagnosis.parse('provider_refused:418')!.code, 'http_autre');
    });

    test('erreurs réseau : un message par cause', () {
      for (final c in ['dns', 'timeout', 'tls', 'connexion_refusee', 'trop_de_redirections', 'url_invalide', 'adresse_refusee', 'reseau']) {
        final d = Diagnosis.parse('provider_error:$c')!;
        expect(d.code, c);
        expect(d.httpStatus, isNull);
        expect(d.message, isNotEmpty);
      }
      expect(Diagnosis.parse('provider_error:dns')!.message, isNot(equals(Diagnosis.parse('provider_error:timeout')!.message)));
    });

    test('tout autre corps n\'est pas un diagnostic (aucun message inventé)', () {
      expect(Diagnosis.parse(''), isNull);
      expect(Diagnosis.parse('<html>Not Found</html>'), isNull);
      expect(Diagnosis.parse('provider_error:http://u:p@h/x'), isNull);
      expect(Diagnosis.parse('provider_refused:45'), isNull);
    });

    test('sondage : ignore ce qui n\'est ni HLS ni film, ne télécharge pas un film entier, jamais d\'exception', () async {
      var calls = 0;
      Map<String, String>? seen;
      Future<({int status, String body})> ok(Uri u, Map<String, String> h) async { calls++; seen = h; return (status: 502, body: 'provider_refused:456'); }
      expect(await probeDiagnosis('https://x/y', 'dash', ok), isNull);
      expect(calls, 0);
      expect((await probeDiagnosis('https://x/y.m3u8', 'hls', ok))!.code, 'http_456');
      expect((await probeDiagnosis('https://x/video.mp4', 'progressive', ok))!.code, 'http_456');
      expect(seen, {'Range': 'bytes=0-0'});
      expect(await probeDiagnosis('https://x/y', 'hls', (u, h) async => throw Exception('réseau coupé')), isNull);
      expect(await probeDiagnosis('https://x/y', 'hls', (u, h) async => (status: 404, body: '')), isNull);
    });
  });
}
