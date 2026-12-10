import 'package:flutter/material.dart';
import '../models/access.dart';
import '../services/api_client.dart';
import '../widgets/access_banner.dart';
import '../device_session.dart';
import 'channels_screen.dart';
import 'iptv_screen.dart';
import 'explore_screen.dart';
import 'favorites_screen.dart';
import 'home_screen.dart';
import 'premium_screen.dart';
import 'profile_screen.dart';

/// Navigation principale : Accueil, Explorer, Chaînes, Favoris, Profil. Seul l'onglet actif est construit.
class AppShell extends StatefulWidget {
  final ApiClient api;
  final DeviceSession? session;
  const AppShell({super.key, required this.api, this.session});
  @override
  State<AppShell> createState() => _AppShellState();
}

class _AppShellState extends State<AppShell> {
  int _tab = 0;
  AccessInfo? _access;

  @override
  void initState() {
    super.initState();
    _loadAccess();
    widget.session?.requestTab.addListener(_openRequestedTab);
  }

  @override
  void dispose() { widget.session?.requestTab.removeListener(_openRequestedTab); super.dispose(); }

  /// Ouverture d'un onglet demandée ailleurs dans l'application (ex. IPTV juste après un test ou un paiement).
  void _openRequestedTab() {
    final t = widget.session?.requestTab.value;
    if (t != null && mounted) { setState(() => _tab = t); widget.session!.requestTab.value = null; }
  }

  /// Relit l'état du compte auprès du serveur (démarre l'essai automatique s'il est dû). Sans effet si injoignable.
  Future<void> _loadAccess() async {
    final a = await widget.api.access();
    if (mounted) setState(() => _access = a);
  }

  void _subscribe() {
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => PremiumScreen(api: widget.api))).then((_) => _loadAccess());
  }

  @override
  Widget build(BuildContext context) {
    final body = switch (_tab) {
      1 => ExploreScreen(api: widget.api),
      2 => ChannelsScreen(api: widget.api),
      5 => widget.session == null ? HomeScreen(api: widget.api) : IptvScreen(api: widget.api, session: widget.session!),
      3 => FavoritesScreen(api: widget.api),
      4 => ProfileScreen(api: widget.api),
      _ => HomeScreen(api: widget.api),
    };
    // Retour de la télécommande : d'abord l'accueil, puis la sortie de l'application.
    return PopScope(
      canPop: _tab == 0,
      onPopInvokedWithResult: (didPop, _) { if (!didPop) setState(() => _tab = 0); },
      child: Scaffold(
      body: body,
      bottomNavigationBar: Column(mainAxisSize: MainAxisSize.min, children: [
        AccessBanner(access: _access, onSubscribe: _subscribe),
        NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (i) { setState(() => _tab = i); _loadAccess(); },
        destinations: const [
          NavigationDestination(icon: Icon(Icons.home_outlined), selectedIcon: Icon(Icons.home), label: 'Accueil'),
          NavigationDestination(icon: Icon(Icons.explore_outlined), selectedIcon: Icon(Icons.explore), label: 'Explorer'),
          NavigationDestination(icon: Icon(Icons.live_tv_outlined), selectedIcon: Icon(Icons.live_tv), label: 'Chaînes'),
          NavigationDestination(icon: Icon(Icons.favorite_border), selectedIcon: Icon(Icons.favorite), label: 'Favoris'),
          NavigationDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: 'Profil'),
          NavigationDestination(icon: Icon(Icons.smart_display_outlined), selectedIcon: Icon(Icons.smart_display), label: 'IPTV'),
        ],
      ),
      ]),
    ));
  }
}
