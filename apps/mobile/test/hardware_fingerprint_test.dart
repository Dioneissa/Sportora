import 'package:flutter_test/flutter_test.dart';
import 'package:sportora/hardware_fingerprint.dart';
import 'package:sportora/services/api_client.dart';

void main() {
  test('Environnement de test (ni Windows, ni Android, ni iOS) : aucune empreinte, jamais d’erreur', () async {
    expect(await loadHardwareFingerprint(), isNull);
  });

  test('ApiClient garde l’empreinte pour l’enregistrement', () {
    final api = ApiClient(baseUrl: 'http://x', deviceId: 'dabc');
    expect(api.fingerprint, isNull);
    api.fingerprint = 'win:{1234-5678}';
    expect(api.fingerprint, 'win:{1234-5678}');
  });
}
