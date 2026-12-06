/// État d'accès de l'APPAREIL (activation IPTV), tel que calculé par le serveur (`GET /v1/device/sync`).
/// Indépendant du compte client : le client n'invente rien et affiche « Non disponible » quand une donnée manque.
class DeviceAccess {
  final String status; // new | scheduled | trial_active | trial_expired | subscription_active | subscription_expired | suspended | revoked | blocked
  final bool entitled;
  final String? kind, message, connectionKind, connectionName, activationCode, deviceName;
  final DateTime? startsAt, endsAt;
  final int? secondsLeft;
  final bool trialOffered;
  final int trialDays;
  final String? trialDenied;

  const DeviceAccess({
    required this.status, required this.entitled, this.kind, this.message, this.connectionKind, this.connectionName, this.activationCode,
    this.deviceName, this.startsAt, this.endsAt, this.secondsLeft, this.trialOffered = false, this.trialDays = 0, this.trialDenied,
  });

  factory DeviceAccess.fromJson(Map<String, dynamic> j) {
    DateTime? d(Object? v) => v is String ? DateTime.tryParse(v)?.toLocal() : null;
    final t = j['trial'] is Map ? Map<String, dynamic>.from(j['trial'] as Map) : const <String, dynamic>{};
    final c = j['connection'] is Map ? Map<String, dynamic>.from(j['connection'] as Map) : const <String, dynamic>{};
    final den = j['trialDenied'];
    return DeviceAccess(
      status: (j['status'] ?? 'new') as String,
      entitled: j['entitled'] == true,
      kind: j['kind'] as String?,
      message: j['message'] as String?,
      connectionKind: c['kind'] as String?,
      connectionName: c['name'] as String?,
      activationCode: j['activationCode'] as String?,
      deviceName: j['deviceName'] as String?,
      startsAt: d(j['startsAt']),
      endsAt: d(j['endsAt']),
      secondsLeft: (j['secondsLeft'] as num?)?.toInt(),
      trialOffered: t['offered'] == true,
      trialDays: (t['days'] as num?)?.toInt() ?? 0,
      trialDenied: den is Map ? den['message'] as String? : null,
    );
  }

  bool get isTrial => status == 'trial_active';

  String get label => switch (status) {
        'trial_active' => 'Test en cours',
        'trial_expired' => 'Test terminé',
        'subscription_active' => 'Abonnement actif',
        'subscription_expired' => 'Abonnement expiré',
        'scheduled' => 'Activation programmée',
        'suspended' => 'Activation suspendue',
        'revoked' => 'Activation révoquée',
        'blocked' => 'Appareil bloqué',
        _ => 'Appareil non activé',
      };

  String? get remainingText {
    final s = secondsLeft;
    if (s == null || s <= 0) return null;
    if (s < 86400) return "moins d'un jour restant";
    final days = (s / 86400).ceil();
    return days == 1 ? '1 jour restant' : '$days jours restants';
  }
}

class PlayerCategory {
  final String id, name;
  final int count;
  const PlayerCategory({required this.id, required this.name, this.count = 0});
  factory PlayerCategory.fromJson(Map<String, dynamic> j) => PlayerCategory(id: '${j['id']}', name: (j['name'] ?? '') as String, count: (j['count'] as num?)?.toInt() ?? 0);
}

class PlayerItem {
  final String id, name;
  final String? logo, categoryId, rating;
  const PlayerItem({required this.id, required this.name, this.logo, this.categoryId, this.rating});
  factory PlayerItem.fromJson(Map<String, dynamic> j) =>
      PlayerItem(id: '${j['id']}', name: (j['name'] ?? '') as String, logo: j['logo'] as String?, categoryId: j['categoryId']?.toString(), rating: j['rating']?.toString());
}

class PlayerPage {
  final int total, page;
  final List<PlayerItem> items;
  const PlayerPage({required this.total, required this.page, required this.items});
  factory PlayerPage.fromJson(Map<String, dynamic> j) => PlayerPage(
        total: (j['total'] as num?)?.toInt() ?? 0, page: (j['page'] as num?)?.toInt() ?? 1,
        items: ((j['items'] ?? const []) as List).map((e) => PlayerItem.fromJson(Map<String, dynamic>.from(e as Map))).toList());
}

class PlayerEpisode {
  final String id, title;
  final int episode;
  final int? durationSecs;
  const PlayerEpisode({required this.id, required this.title, required this.episode, this.durationSecs});
}

class PlayerSeason {
  final int season;
  final List<PlayerEpisode> episodes;
  const PlayerSeason(this.season, this.episodes);
}

class PlayerSeries {
  final String? name, plot;
  final List<PlayerSeason> seasons;
  const PlayerSeries({this.name, this.plot, this.seasons = const []});
  factory PlayerSeries.fromJson(Map<String, dynamic> j) => PlayerSeries(
        name: j['name'] as String?, plot: j['plot'] as String?,
        seasons: ((j['seasons'] ?? const []) as List).map((s) {
          final m = Map<String, dynamic>.from(s as Map);
          return PlayerSeason((m['season'] as num).toInt(), ((m['episodes'] ?? const []) as List).map((e) {
            final x = Map<String, dynamic>.from(e as Map);
            return PlayerEpisode(id: '${x['id']}', title: (x['title'] ?? '') as String, episode: (x['episode'] as num?)?.toInt() ?? 0, durationSecs: (x['durationSecs'] as num?)?.toInt());
          }).toList());
        }).toList());
}

class EpgProgram {
  final String title;
  final String? description;
  final DateTime? start, end;
  const EpgProgram({required this.title, this.description, this.start, this.end});
}

class PlayStart {
  final String url, protocol;
  const PlayStart(this.url, this.protocol);
}
