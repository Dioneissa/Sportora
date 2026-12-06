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
  final String? homeLogo, awayLogo, competitionId;
  final DateTime startsAt;
  final MatchStatus status;
  final int? homeScore, awayScore;
  /// Infos temps réel du fournisseur de scores : minute/horloge, détail, chaînes qui diffusent.
  final String? clock, detail;
  final List<String> broadcasts;

  const MatchItem({
    required this.id, required this.competition, required this.sportSlug,
    required this.homeName, required this.awayName, this.homeLogo, this.awayLogo, this.competitionId,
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
      competitionId: comp['id'] as String?,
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
  /// Flux Premium non lisibles par ce visiteur (identifiants seulement : jamais d'URL).
  final int lockedCount;
  final bool loggedIn, premium;
  /// Motif quand rien n'est lisible : territory | expired | no_license | inactive.
  final String? reason;
  /// Décision serveur « que proposer ? » : open | login_required | trial_available | subscribe | not_included | suspended | unavailable.
  final String? gateState;
  /// Le serveur propose l'essai gratuit pour ce contenu.
  final bool trialAvailable;
  const StreamInfo({required this.sources, required this.officialLinks, this.lockedCount = 0, this.loggedIn = false, this.premium = false, this.reason, this.gateState, this.trialAvailable = false});
  /// Contenu autorisé dans le pays mais fermé pour ce compte : c'est ici que le test gratuit / l'abonnement est proposé.
  bool get needsAccess => const {'login_required', 'trial_available', 'subscribe', 'not_included'}.contains(gateState);
  factory StreamInfo.fromJson(Map<String, dynamic> j) {
    final access = (j['access'] is Map) ? Map<String, dynamic>.from(j['access'] as Map) : const <String, dynamic>{};
    return StreamInfo(
      sources: ((j['sources'] ?? []) as List).map((e) => StreamSource.fromJson(e as Map<String, dynamic>)).toList(),
      officialLinks: ((j['officialLinks'] ?? []) as List).map((e) => (e as Map<String, dynamic>)['url'] as String).toList(),
      lockedCount: ((j['locked'] ?? const []) as List).length,
      loggedIn: access['loggedIn'] == true,
      premium: access['premium'] == true,
      reason: access['reason'] as String?,
      gateState: access['gate'] is Map ? (access['gate'] as Map)['state'] as String? : null,
      trialAvailable: access['gate'] is Map && (access['gate'] as Map)['trialAvailable'] == true,
    );
  }
}

/// Offre Premium (prix fixé par l'administration, jamais par le client).
class PlanOffer {
  final String code, name, interval, currency;
  final int priceCents, durationDays, maxDevices;
  final String? description;
  final List<String> features;
  const PlanOffer({required this.code, required this.name, required this.interval, required this.currency, required this.priceCents,
      required this.durationDays, required this.maxDevices, this.description, this.features = const []});
  factory PlanOffer.fromJson(Map<String, dynamic> j) => PlanOffer(
        code: j['code'] as String, name: j['name'] as String, interval: j['interval'] as String, currency: (j['currency'] ?? 'XOF').toString().trim(),
        priceCents: j['price_cents'] as int, durationDays: (j['duration_days'] ?? 30) as int, maxDevices: (j['max_devices'] ?? 2) as int,
        description: j['description'] as String?, features: ((j['features'] ?? const []) as List).map((e) => '$e').toList(),
      );
  /// Prix lisible. Le XOF n'a pas de centimes en pratique : price_cents est stocké tel que saisi par l'administration.
  String get priceLabel => '${(priceCents / 100).toStringAsFixed(priceCents % 100 == 0 ? 0 : 2)} $currency';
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

/// Résultat de recherche : une équipe ou une compétition.
class SearchHit {
  final String kind; // 'team' | 'competition'
  final String id, name;
  final String? logoUrl, sport;
  const SearchHit({required this.kind, required this.id, required this.name, this.logoUrl, this.sport});
}

class SearchResults {
  final List<SearchHit> teams, competitions;
  const SearchResults({this.teams = const [], this.competitions = const []});
  bool get isEmpty => teams.isEmpty && competitions.isEmpty;
  factory SearchResults.fromJson(Map<String, dynamic> j) => SearchResults(
        teams: ((j['teams'] ?? const []) as List)
            .map((e) => _hit('team', e as Map<String, dynamic>)).toList(),
        competitions: ((j['competitions'] ?? const []) as List)
            .map((e) => _hit('competition', e as Map<String, dynamic>)).toList(),
      );
  static SearchHit _hit(String kind, Map<String, dynamic> e) => SearchHit(
      kind: kind, id: e['id'] as String, name: e['name'] as String,
      logoUrl: e['logoUrl'] as String?, sport: e['sport'] as String?);
}

class PopularCompetition {
  final String id, name, sport;
  final int matches, live;
  const PopularCompetition({required this.id, required this.name, required this.sport, required this.matches, required this.live});
  factory PopularCompetition.fromJson(Map<String, dynamic> j) => PopularCompetition(
      id: j['id'] as String, name: j['name'] as String, sport: (j['sport'] ?? '') as String,
      matches: (j['matches'] ?? 0) as int, live: (j['live'] ?? 0) as int);
}

class NextMatch {
  final String matchId, opponent;
  final DateTime startsAt;
  final MatchStatus status;
  const NextMatch({required this.matchId, required this.opponent, required this.startsAt, required this.status});
  factory NextMatch.fromJson(Map<String, dynamic> j) => NextMatch(
      matchId: j['matchId'] as String, opponent: (j['opponent'] ?? '') as String,
      startsAt: DateTime.parse(j['startsAt'] as String).toLocal(), status: parseStatus(j['status'] as String?));
}

class FavoriteTeam {
  final String id, name;
  final String? logoUrl;
  final NextMatch? next;
  const FavoriteTeam({required this.id, required this.name, this.logoUrl, this.next});
  factory FavoriteTeam.fromJson(Map<String, dynamic> j) => FavoriteTeam(
      id: j['id'] as String, name: j['name'] as String, logoUrl: j['logoUrl'] as String?,
      next: j['next'] == null ? null : NextMatch.fromJson(j['next'] as Map<String, dynamic>));
}

class FavoriteItem {
  final String id, name;
  const FavoriteItem({required this.id, required this.name});
}

class Favorites {
  final List<FavoriteTeam> teams;
  final List<FavoriteItem> competitions, sports;
  const Favorites({this.teams = const [], this.competitions = const [], this.sports = const []});
  bool get isEmpty => teams.isEmpty && competitions.isEmpty && sports.isEmpty;
  factory Favorites.fromJson(Map<String, dynamic> j) {
    List<FavoriteItem> items(Object? v) => ((v ?? const []) as List)
        .map((e) => FavoriteItem(id: (e as Map<String, dynamic>)['id'] as String, name: e['name'] as String)).toList();
    return Favorites(
      teams: ((j['teams'] ?? const []) as List).map((e) => FavoriteTeam.fromJson(e as Map<String, dynamic>)).toList(),
      competitions: items(j['competitions']),
      sports: items(j['sports']),
    );
  }
}
