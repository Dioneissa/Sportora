import 'models.dart';

/// Catégories proposées par le serveur (libellés français). Jamais une liste de chaînes : seulement des étiquettes de filtre.
const kTvCategories = <String, String>{
  'sport': 'Sport',
  'football': 'Football',
  'basketball': 'Basketball',
  'tennis': 'Tennis',
  'motorsport': 'Sports automobiles',
  'sports-news': 'Actualités sportives',
  'general': 'Chaînes généralistes',
};
String categoryLabel(String? c) => c == null ? '' : (kTvCategories[c] ?? c);

const _langNames = <String, String>{'fr': 'Français', 'en': 'Anglais', 'ar': 'Arabe', 'es': 'Espagnol', 'pt': 'Portugais', 'de': 'Allemand', 'it': 'Italien', 'tr': 'Turc', 'wo': 'Wolof'};
String languageLabel(String code) => _langNames[code.toLowerCase()] ?? code.toUpperCase();

/// Une chaîne du catalogue, telle que visible par CE visiteur (l'accès est décidé par le serveur).
class TvChannel {
  final String id, kind, name, access, requiresPlan;
  final String? logoUrl, country, category, description;
  final List<String> languages;
  final bool live, favorite, isDemo;
  const TvChannel({
    required this.id, required this.name, this.kind = 'free', this.access = 'available', this.requiresPlan = 'free',
    this.logoUrl, this.country, this.category, this.description, this.languages = const [],
    this.live = false, this.favorite = false, this.isDemo = false,
  });

  factory TvChannel.fromJson(Map<String, dynamic> j) => TvChannel(
        id: j['id'] as String,
        name: (j['name'] ?? '') as String,
        kind: (j['kind'] ?? 'free') as String,
        access: (j['access'] is String ? j['access'] : 'available') as String,
        requiresPlan: (j['requiresPlan'] ?? 'free') as String,
        logoUrl: (j['logoUrl'] ?? j['logo_url']) as String?,
        country: j['country'] as String?,
        category: j['category'] as String?,
        description: j['description'] as String?,
        languages: ((j['languages'] ?? const []) as List).map((e) => e.toString()).toList(),
        live: j['live'] == true,
        favorite: j['favorite'] == true,
        isDemo: j['isDemo'] == true,
      );

  /// Chaîne réservée à un abonnement que le visiteur n'a pas.
  bool get locked => access == 'locked';
  TvChannel withFavorite(bool v) => TvChannel(
        id: id, name: name, kind: kind, access: access, requiresPlan: requiresPlan, logoUrl: logoUrl, country: country,
        category: category, description: description, languages: languages, live: live, favorite: v, isDemo: isDemo);
}

/// Une diffusion programmée (match sur une chaîne).
class TvScheduleItem {
  final String matchId, status, homeName, awayName, competition;
  final String? competitionId, homeLogo, awayLogo;
  final DateTime startsAt;
  final DateTime? endsAt;
  final int? homeScore, awayScore;
  const TvScheduleItem({
    required this.matchId, required this.status, required this.homeName, required this.awayName, required this.competition,
    required this.startsAt, this.competitionId, this.homeLogo, this.awayLogo, this.endsAt, this.homeScore, this.awayScore,
  });
  factory TvScheduleItem.fromJson(Map<String, dynamic> j) {
    Map<String, dynamic> m(Object? v) => v is Map ? Map<String, dynamic>.from(v) : <String, dynamic>{};
    final comp = m(j['competition']), home = m(j['home']), away = m(j['away']);
    return TvScheduleItem(
      matchId: j['matchId'] as String,
      status: (j['status'] ?? 'scheduled') as String,
      homeName: (home['name'] ?? 'Équipe A') as String,
      awayName: (away['name'] ?? 'Équipe B') as String,
      competition: (comp['name'] ?? '') as String,
      competitionId: comp['id'] as String?,
      homeLogo: home['logo_url'] as String?,
      awayLogo: away['logo_url'] as String?,
      startsAt: DateTime.parse(j['startsAt'] as String).toLocal(), // affiché dans le fuseau de l'appareil
      endsAt: j['endsAt'] == null ? null : DateTime.tryParse(j['endsAt'] as String)?.toLocal(),
      homeScore: j['homeScore'] as int?,
      awayScore: j['awayScore'] as int?,
    );
  }

  /// Pour ouvrir la page du match existante.
  MatchItem toMatchItem() => MatchItem(
        id: matchId, competition: competition, competitionId: competitionId, sportSlug: '', homeName: homeName, awayName: awayName,
        homeLogo: homeLogo, awayLogo: awayLogo, startsAt: startsAt, status: parseStatus(status), homeScore: homeScore, awayScore: awayScore);
}

class TvAccess {
  final String state; // available | locked | denied
  final String? reason, message;
  const TvAccess({required this.state, this.reason, this.message});
  factory TvAccess.fromJson(Map<String, dynamic> j) => TvAccess(state: (j['state'] ?? 'denied') as String, reason: j['reason'] as String?, message: j['message'] as String?);
  bool get available => state == 'available';
  bool get locked => state == 'locked';
}

class TvChannelPage {
  final TvChannel channel;
  final TvAccess access;
  final List<TvScheduleItem> now, upcoming, past;
  const TvChannelPage({required this.channel, required this.access, this.now = const [], this.upcoming = const [], this.past = const []});
  factory TvChannelPage.fromJson(Map<String, dynamic> j) {
    List<TvScheduleItem> items(Object? v) => ((v ?? const []) as List).map((e) => TvScheduleItem.fromJson(Map<String, dynamic>.from(e as Map))).toList();
    final s = Map<String, dynamic>.from((j['schedule'] ?? const {}) as Map);
    final ch = Map<String, dynamic>.from(j['channel'] as Map);
    final fav = j['favorite'] == true;
    return TvChannelPage(
      channel: TvChannel.fromJson({...ch, 'favorite': fav}),
      access: TvAccess.fromJson(Map<String, dynamic>.from((j['access'] ?? const {}) as Map)),
      now: items(s['now']), upcoming: items(s['upcoming']), past: items(s['past']),
    );
  }
}

/// Source lisible fournie par le serveur : adresse Sportora à jeton (jamais celle du fournisseur).
class PlayableSource {
  final String id, protocol, url;
  final String? drm, label;
  final int priority;
  /// En-têtes de lecture directe exigés par le fournisseur (User-Agent, Referer) ; vide pour une URL Sportora.
  final Map<String, String> headers;
  const PlayableSource({required this.id, required this.protocol, required this.url, this.drm, this.label, this.priority = 100, this.headers = const {}});
  factory PlayableSource.fromJson(Map<String, dynamic> j) => PlayableSource(
        id: j['id'] as String, protocol: (j['protocol'] ?? 'hls') as String, url: j['url'] as String,
        drm: j['drm'] as String?, label: j['label'] as String?, priority: (j['priority'] ?? 100) as int);
  factory PlayableSource.fromStream(StreamSource s) => PlayableSource(id: s.id, protocol: s.protocol, url: s.url, drm: s.drm);
}

class TvPlay {
  final List<PlayableSource> sources;
  final List<String> officialLinks;
  const TvPlay({required this.sources, this.officialLinks = const []});
  factory TvPlay.fromJson(Map<String, dynamic> j) => TvPlay(
        sources: ((j['sources'] ?? const []) as List).map((e) => PlayableSource.fromJson(Map<String, dynamic>.from(e as Map))).toList(),
        officialLinks: ((j['officialLinks'] ?? const []) as List).map((e) => e.toString()).toList());
}

/// Chaîne qui diffuse un match, avec l'accès du visiteur.
class MatchChannel {
  final String channelId, name, access, requiresPlan;
  final String? logoUrl;
  const MatchChannel({required this.channelId, required this.name, required this.access, this.requiresPlan = 'free', this.logoUrl});
  factory MatchChannel.fromJson(Map<String, dynamic> j) => MatchChannel(
        channelId: j['channelId'] as String, name: (j['name'] ?? '') as String, access: (j['access'] ?? 'available') as String,
        requiresPlan: (j['requiresPlan'] ?? 'free') as String, logoUrl: j['logoUrl'] as String?);
  bool get locked => access == 'locked';
}
