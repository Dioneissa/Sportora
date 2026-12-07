import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:sportora/device_id.dart';

void main() {
  test('Premier lancement : un identifiant est créé puis conservé', () async {
    SharedPreferences.setMockInitialValues({});
    final first = await loadDeviceId();
    expect(first, matches(RegExp(r'^d[0-9a-z]{24}$')));
    expect(await loadDeviceId(), first);                       // deuxième lancement, redémarrage, nouveau build : même identifiant
    expect((await SharedPreferences.getInstance()).getString('device_id'), first);
  });

  test('Un identifiant déjà stocké (ancien build, mise à jour) n’est jamais remplacé', () async {
    SharedPreferences.setMockInitialValues({'device_id': 'dabcdefghijklmnopqrstuvwx'});
    expect(await loadDeviceId(), 'dabcdefghijklmnopqrstuvwx');
  });
}
