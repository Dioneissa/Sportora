class Sport {
  final String id, slug, name;
  const Sport({required this.id, required this.slug, required this.name});
  factory Sport.fromJson(Map<String, dynamic> j) =>
      Sport(id: j['id'] as String, slug: j['slug'] as String, name: j['name'] as String);
}

enum MatchStatus { scheduled, live, finished, postponed, cancelled }

MatchStatus parseStatus(String? s) => MatchStatus.values.firstWhere(
    (e) => e.name == s, orElse: () => MatchStatus.scheduled);

/// Convertit en Map même quand le champ est absent ou null (le serveur peut omettre des jointures).
Map<String, dynamic> _map(Object? v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};

class MatchItem {
  final String id, competition, sportSlug, homeName, awayName;
  final String? homeLogo, awayLogo;
  final DateTime startsAt;
  final MatchStatus status;
  final int? homeScore, awayScore;
  /// Infos temps réel du fournisseur de scores : minute/horloge, détail, chaînes qui diffusent.
  final String? clock, detail;
  final List<String> broadcasts;

  const MatchItem({
    required this.id, required this.competition, required this.sportSlug,
    required this.homeName, required this.awayName, this.homeLogo, this.awayLogo,
    required this.startsAt, required this.status, this.homeScore, this.awayScore,
    this.clock, this.detail, this.broadcasts = const [],
  });

  factory MatchItem.fromJson(Map<String, dynamic> j) {
    final comp = _map(j['competitions']);
    final sport = _map(comp['sports']);
    final home = _map(j['home']);
    final away = _map(j['away']);
    final stats = _map(j['stats']);
    return MatchItem(
      id: j['id'] as String,
      competition: (comp['name'] ?? '') as String,
      sportSlug: (sport['slug'] ?? '') as String,
      homeName: (home['name'] ?? 'Équipe A') as String,
      awayName: (away['name'] ?? 'Équipe B') as String,
      homeLogo: home['logo_url'] as String?,
      awayLogo: away['logo_url'] as String?,
      startsAt: DateTime.parse(j['starts_at'] as String).toLocal(),
      status: parseStatus(j['status'] as String?),
      homeScore: j['home_score'] as int?,
      awayScore: j['away_score'] as int?,
      clock: stats['clock']?.toString(),
      detail: stats['detail']?.toString(),
      broadcasts: ((stats['broadcasts'] ?? const []) as List).map((e) => e.toString()).toList(),
    );
  }

  bool get hasScore => homeScore != null && awayScore != null;
}

class StreamSource {
  final String id, protocol, url;
  final String? drm;
  const StreamSource({required this.id, required this.protocol, required this.url, this.drm});
  factory StreamSource.fromJson(Map<String, dynamic> j) => StreamSource(
      id: j['id'] as String, protocol: j['protocol'] as String,
      url: j['url'] as String, drm: j['drm'] as String?);
}

class StreamInfo {
  final List<StreamSource> sources;
  final List<String> officialLinks;
  const StreamInfo({required this.sources, required this.officialLinks});
  factory StreamInfo.fromJson(Map<String, dynamic> j) => StreamInfo(
        sources: ((j['sources'] ?? []) as List)
            .map((e) => StreamSource.fromJson(e as Map<String, dynamic>)).toList(),
        officialLinks: ((j['officialLinks'] ?? []) as List)
            .map((e) => (e as Map<String, dynamic>)['url'] as String).toList(),
      );
}

/// Chaîne de sport gratuite diffusée par son éditeur (annuaire public, liste blanche côté serveur).
class LiveChannel {
  final String id, name, url;
  final String? country, logoUrl;
  const LiveChannel({required this.id, required this.name, required this.url, this.country, this.logoUrl});
  factory LiveChannel.fromJson(Map<String, dynamic> j) => LiveChannel(
      id: j['id'] as String, name: j['name'] as String, url: j['url'] as String,
      country: j['country'] as String?, logoUrl: j['logoUrl'] as String?);
}
