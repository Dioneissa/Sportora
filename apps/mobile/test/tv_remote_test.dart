import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:sportora/screens/shell.dart';
import 'package:sportora/services/api_client.dart';
import 'package:sportora/theme.dart';
import 'package:sportora/tv.dart';

ApiClient _api() => ApiClient(baseUrl: 'http://x/v1', client: MockClient((_) async => http.Response('{}', 503)), token: () => null);

Future<void> _pumpShell(WidgetTester t, {bool tv = true}) async {
  await t.pumpWidget(MaterialApp(theme: buildTheme(tv: tv), home: AppShell(api: _api())));
  await t.pump();
}

void main() {
  test('détection : le mode Leanback identifie une télévision', () {
    expect(hasLeanback(['android.hardware.wifi', 'android.software.leanback']), isTrue);
    expect(hasLeanback(['android.hardware.touchscreen']), isFalse);
    expect(hasLeanback(const []), isFalse);
  });

  test('thème : le focus est plus visible sur télévision', () {
    expect(buildTheme(tv: true).focusColor.a, greaterThan(buildTheme().focusColor.a));
  });

  testWidgets('télécommande : les flèches déplacent le focus entre les onglets, OK active', (t) async {
    await _pumpShell(t);
    expect(find.byType(NavigationBar), findsOneWidget);
    // Donne le focus au premier onglet puis navigue à la télécommande.
    final first = find.text('Accueil');
    Focus.of(t.element(first)).requestFocus();
    await t.pump();
    final before = FocusManager.instance.primaryFocus;
    await t.sendKeyEvent(LogicalKeyboardKey.arrowRight); await t.pump();
    expect(FocusManager.instance.primaryFocus, isNot(before));
    await t.sendKeyEvent(LogicalKeyboardKey.select); await t.pump();
    expect(tester(t).selectedIndex, 1);
  });

  testWidgets('retour de la télécommande : revient à l’accueil avant de quitter', (t) async {
    await _pumpShell(t);
    await t.tap(find.text('Chaînes')); await t.pump();
    expect(tester(t).selectedIndex, 2);
    await t.binding.handlePopRoute(); await t.pump();
    expect(tester(t).selectedIndex, 0);
  });
}

NavigationBar tester(WidgetTester t) => t.widget<NavigationBar>(find.byType(NavigationBar));
