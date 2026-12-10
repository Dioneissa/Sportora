/// Diagnostic d'un échec de lecture, tel que le relais le rapporte (`provider_refused:NNN` ou `provider_error:<code>`).
/// Le relais ne renvoie que ce code : jamais d'adresse ni d'identifiant. Le texte affiché est décidé ici.
class Diagnosis {
  final String code; // ex. « http_456 », « dns », « timeout »
  const Diagnosis(this.code);

  /// Reconnaît le corps de réponse du relais ; null si ce n'est pas un diagnostic.
  static Diagnosis? parse(String body) {
    final t = body.trim();
    final refused = RegExp(r'^provider_refused:(\d{3})$').firstMatch(t);
    if (refused != null) return Diagnosis.fromStatus(int.parse(refused.group(1)!));
    final error = RegExp(r'^provider_error:([a-z0-9_]{2,40})$').firstMatch(t);
    return error != null ? Diagnosis(error.group(1)!) : null;
  }

  factory Diagnosis.fromStatus(int s) {
    if ({401, 403, 404, 416, 429, 456}.contains(s)) return Diagnosis('http_$s');
    if (s >= 500 && s <= 599) return const Diagnosis('http_5xx');
    return const Diagnosis('http_autre');
  }

  /// Code HTTP quand la cause en est un, sinon null.
  int? get httpStatus => RegExp(r'^http_(\d{3})$').firstMatch(code) != null ? int.parse(code.substring(5)) : null;

  /// Refus ou impossibilité qu'une nouvelle tentative sur la même source ne corrigera pas (abonnement, droits, adresse, configuration).
  /// Un 456 confirmé par le relais est un refus propre au fournisseur : on ne le retente pas en boucle ; l'utilisateur peut réessayer à la main.
  bool get isDefinitive => const {'http_401', 'http_403', 'http_404', 'http_416', 'http_456', 'dns', 'tls', 'trop_de_redirections', 'url_invalide', 'adresse_refusee'}.contains(code);

  /// Limite de requêtes ou de connexions simultanées : on réessaie, mais avec une temporisation plus longue.
  bool get isRateLimited => code == 'http_429';

  /// Message clair pour le client ; la cause technique reste dans le journal administrateur.
  String get message {
    switch (code) {
      case 'http_401': return 'Le fournisseur IPTV refuse les identifiants de cette ligne (HTTP 401). Contactez votre revendeur.';
      case 'http_403': return 'Le fournisseur IPTV interdit l’accès à ce flux (HTTP 403). Contactez votre revendeur.';
      case 'http_404': return 'Ce flux n’existe plus chez le fournisseur (HTTP 404). Essayez une autre chaîne.';
      case 'http_416': return 'Le fournisseur n’accepte pas cette demande de lecture partielle (HTTP 416).';
      case 'http_429': return 'Trop de demandes ou de connexions simultanées sur cette ligne (HTTP 429). Fermez les autres lecteurs puis réessayez.';
      case 'http_456': return 'Le fournisseur IPTV refuse la lecture de cette ligne (HTTP 456). Contactez votre revendeur ; le reste de l’application fonctionne normalement.';
      case 'http_5xx': return 'Le serveur du fournisseur IPTV rencontre une panne. Réessayez dans quelques minutes.';
      case 'http_autre': return 'Le fournisseur IPTV a répondu de façon inattendue. Réessayez ou contactez votre revendeur.';
      case 'dns': return 'Le serveur du fournisseur IPTV est introuvable (nom de domaine inconnu). Contactez votre revendeur.';
      case 'connexion_refusee': return 'Le serveur du fournisseur IPTV refuse la connexion. Réessayez plus tard.';
      case 'timeout': return 'Le fournisseur IPTV ne répond pas à temps. Réessayez plus tard.';
      case 'tls': return 'Connexion sécurisée impossible avec le fournisseur IPTV (certificat invalide).';
      case 'trop_de_redirections': return 'Le fournisseur IPTV renvoie la demande en boucle. Contactez votre revendeur.';
      case 'url_invalide': return 'L’adresse du fournisseur IPTV est invalide. Contactez votre revendeur.';
      case 'adresse_refusee': return 'L’adresse du fournisseur IPTV n’est pas autorisée par la sécurité de SPORTORA.';
      default: return 'Le fournisseur IPTV est injoignable pour le moment. Réessayez plus tard.';
    }
  }
}

/// Texte affiché quand aucune cause n'a pu être établie (par exemple en lecture directe : le lecteur ne communique pas le code du fournisseur).
const String noDiagnosisMessage = 'Aucune source lisible pour le moment. Le reste de l’application fonctionne normalement.';

/// Interroge l'adresse de lecture après un échec et en tire le diagnostic du relais. Un film n'est jamais téléchargé : une plage d'un octet suffit.
/// Retourne null si l'adresse ne répond pas par un diagnostic (lecture directe, réseau coupé…).
Future<Diagnosis?> probeDiagnosis(String url, String protocol, Future<({int status, String body})> Function(Uri uri, Map<String, String> headers) get) async {
  if (protocol != 'hls' && protocol != 'progressive') return null;
  try {
    final r = await get(Uri.parse(url), protocol == 'progressive' ? const {'Range': 'bytes=0-0'} : const {}).timeout(const Duration(seconds: 8));
    return Diagnosis.parse(r.body); // un 404 nu n'est pas interprété : le relais répond pareil quand l'accès est retiré
  } catch (_) { return null; }
}
