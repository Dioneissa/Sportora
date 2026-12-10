import 'package:flutter_test/flutter_test.dart';
import 'package:sportora/services/diagnosis.dart';
import 'package:sportora/services/failover.dart';

Diagnosis _d(String body) => Diagnosis.parse(body)!;

void main() {
  group('Refus fournisseur : jamais de reconnexion en boucle', () {
    test('un refus définitif (456, 401, 403, 404) ne retente pas la même source', () {
      for (final body in ['provider_refused:456', 'provider_refused:401', 'provider_refused:403', 'provider_refused:404']) {
        final f = Failover(1);
        expect(f.onFailure(duringPlayback: true, diagnosis: _d(body)), FailoverAction.giveUp, reason: body);
        expect(f.retries, 0, reason: body);
      }
    });
    test('le refus définitif passe tout de suite à la source suivante, sans attente', () {
      final f = Failover(2);
      expect(f.onFailure(duringPlayback: true, diagnosis: _d('provider_refused:456')), FailoverAction.nextSource);
      expect(f.index, 1);
      expect(f.onFailure(duringPlayback: true, diagnosis: _d('provider_refused:456')), FailoverAction.giveUp);
    });
    test('erreur temporaire (5xx, timeout, coupure) : reconnexion limitée à maxRetries, puis abandon', () {
      for (final body in ['provider_refused:503', 'provider_error:timeout', 'provider_error:connexion_refusee']) {
        final f = Failover(1, maxRetries: 2);
        expect(f.onFailure(duringPlayback: true, diagnosis: _d(body)), FailoverAction.retrySame, reason: body);
        expect(f.onFailure(duringPlayback: true, diagnosis: _d(body)), FailoverAction.retrySame, reason: body);
        expect(f.onFailure(duringPlayback: true, diagnosis: _d(body)), FailoverAction.giveUp, reason: body);
      }
    });
    test('sans diagnostic (cause inconnue) : comportement habituel conservé', () {
      final f = Failover(1);
      expect(f.onFailure(duringPlayback: true), FailoverAction.retrySame);
      expect(f.onFailure(duringPlayback: false), FailoverAction.giveUp);
    });
    test('HTTP 429 : réessai autorisé mais avec temporisation plus longue, croissante', () {
      final f = Failover(1, maxRetries: 3);
      final limited = _d('provider_refused:429');
      expect(limited.isRateLimited, isTrue); expect(limited.isDefinitive, isFalse);
      f.onFailure(duringPlayback: true, diagnosis: limited);
      final first = f.backoffFor(limited);
      expect(first, greaterThan(f.backoff));
      f.onFailure(duringPlayback: true, diagnosis: limited);
      expect(f.backoffFor(limited), greaterThan(first));
    });
    test('reprise après une erreur temporaire : le succès remet le compteur à zéro', () {
      final f = Failover(1, maxRetries: 2);
      f.onFailure(duringPlayback: true, diagnosis: _d('provider_error:timeout'));
      f.onSuccess();
      expect(f.retries, 0);
      expect(f.onFailure(duringPlayback: true, diagnosis: _d('provider_error:timeout')), FailoverAction.retrySame);
    });
    test('un changement de source remet les tentatives à zéro (ancienne tentative sans effet sur la nouvelle)', () {
      final f = Failover(3, maxRetries: 2);
      f.onFailure(duringPlayback: true); f.select(2);
      expect(f.retries, 0); expect(f.index, 2);
    });
    test('classification : le 456 est un refus fournisseur distinct d’une erreur du relais', () {
      final refused = _d('provider_refused:456');
      expect(refused.code, 'http_456'); expect(refused.message, contains('fournisseur'));
      expect(refused.message, isNot(contains('relais')));
      expect(Diagnosis.parse('relay_error:manifest_too_large'), isNull);   // erreur interne : pas un diagnostic fournisseur
      expect(_d('provider_error:dns').isDefinitive, isTrue);
    });
  });
}
