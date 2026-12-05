import 'package:flutter/material.dart';
import '../models/models.dart';
import '../screens/match_detail_screen.dart';
import '../services/api_client.dart';
import 'match_card.dart';

/// Grille adaptative de cartes de match : 1 colonne (téléphone), 2-3 (tablette, TV).
class MatchGrid extends StatelessWidget {
  final List<MatchItem> matches;
  final ApiClient api;
  final Future<void> Function() onRefresh;
  const MatchGrid({super.key, required this.matches, required this.api, required this.onRefresh});

  @override
  Widget build(BuildContext context) => RefreshIndicator(
        onRefresh: onRefresh,
        child: LayoutBuilder(builder: (context, c) {
          final cols = c.maxWidth >= 1200 ? 3 : c.maxWidth >= 800 ? 2 : 1;
          return GridView.builder(
            padding: const EdgeInsets.all(16),
            gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
                crossAxisCount: cols, mainAxisExtent: 168, crossAxisSpacing: 8, mainAxisSpacing: 8),
            itemCount: matches.length,
            itemBuilder: (_, i) => MatchCard(
              match: matches[i],
              onTap: () => Navigator.of(context).push(
                  MaterialPageRoute(builder: (_) => MatchDetailScreen(match: matches[i], api: api))),
            ),
          );
        }),
      );
}
