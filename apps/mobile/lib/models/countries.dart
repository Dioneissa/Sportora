/// Pays proposés à l'inscription (code ISO 3166-1 alpha-2). Préférence de profil uniquement :
/// le contrôle des droits vidéo repose sur le pays détecté côté serveur, jamais sur ce choix.
const countries = <String, String>{
  'SN': 'Sénégal', 'CI': 'Côte d’Ivoire', 'ML': 'Mali', 'GN': 'Guinée', 'BF': 'Burkina Faso',
  'CM': 'Cameroun', 'MA': 'Maroc', 'DZ': 'Algérie', 'TN': 'Tunisie', 'NG': 'Nigéria',
  'GH': 'Ghana', 'FR': 'France', 'BE': 'Belgique', 'CH': 'Suisse', 'CA': 'Canada',
  'GB': 'Royaume-Uni', 'ES': 'Espagne', 'IT': 'Italie', 'DE': 'Allemagne', 'PT': 'Portugal',
  'US': 'États-Unis', 'BR': 'Brésil',
};
