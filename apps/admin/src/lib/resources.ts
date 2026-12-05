export type Role = 'user' | 'support' | 'editor' | 'admin' | 'super_admin';
export const RANK: Record<Role, number> = { user: 0, support: 1, editor: 2, admin: 3, super_admin: 4 };

export interface Field { name: string; label: string; type: 'text' | 'number' | 'bool' | 'select' | 'datetime' | 'list' | 'textlist'; options?: string[]; required?: boolean }
export interface ResourceView { name: string; title: string; min: Role; write: Role | null; columns: string[]; fields: Field[]; note?: string }

const tiers = ['free', 'monthly', 'quarterly', 'yearly'];

export const RESOURCE_VIEWS: ResourceView[] = [
  { name: 'sports', title: 'Sports', min: 'editor', write: 'admin', columns: ['slug', 'name', 'is_active'],
    fields: [{ name: 'slug', label: 'Identifiant', type: 'text', required: true }, { name: 'name', label: 'Nom', type: 'text', required: true }, { name: 'is_active', label: 'Actif', type: 'bool' }] },
  { name: 'competitions', title: 'Compétitions', min: 'editor', write: 'editor', columns: ['name', 'country_code', 'tier', 'is_amateur'],
    fields: [{ name: 'sport_id', label: 'ID du sport', type: 'text', required: true }, { name: 'name', label: 'Nom', type: 'text', required: true }, { name: 'country_code', label: 'Pays (ex. SN)', type: 'text' }, { name: 'tier', label: 'Division (1 = élite)', type: 'number' }, { name: 'is_amateur', label: 'Amateur', type: 'bool' }] },
  { name: 'teams', title: 'Équipes', min: 'editor', write: 'editor', columns: ['name', 'short_name', 'country_code'],
    fields: [{ name: 'sport_id', label: 'ID du sport', type: 'text', required: true }, { name: 'name', label: 'Nom', type: 'text', required: true }, { name: 'short_name', label: 'Nom court', type: 'text' }, { name: 'country_code', label: 'Pays', type: 'text' }, { name: 'logo_url', label: 'Logo (URL)', type: 'text' }] },
  { name: 'matches', title: 'Matchs', min: 'editor', write: 'editor', columns: ['id', 'starts_at', 'status', 'home_score', 'away_score'],
    fields: [{ name: 'competition_id', label: 'ID compétition', type: 'text', required: true }, { name: 'home_team_id', label: 'ID équipe domicile', type: 'text' }, { name: 'away_team_id', label: 'ID équipe extérieur', type: 'text' }, { name: 'starts_at', label: 'Début', type: 'datetime', required: true }, { name: 'status', label: 'Statut', type: 'select', options: ['scheduled', 'live', 'finished', 'postponed', 'cancelled'] }, { name: 'home_score', label: 'Score domicile', type: 'number' }, { name: 'away_score', label: 'Score extérieur', type: 'number' }] },
  { name: 'data-providers', title: 'Fournisseurs de données', min: 'admin', write: 'admin', columns: ['code', 'name', 'priority', 'is_active'],
    fields: [{ name: 'code', label: 'Code', type: 'text', required: true }, { name: 'name', label: 'Nom', type: 'text', required: true }, { name: 'priority', label: 'Priorité (petit = d’abord)', type: 'number' }, { name: 'is_active', label: 'Actif', type: 'bool' }] },
  { name: 'video-providers', title: 'Fournisseurs vidéo', min: 'admin', write: 'admin', columns: ['id', 'code', 'name', 'is_active'],
    fields: [{ name: 'code', label: 'Code', type: 'text', required: true }, { name: 'name', label: 'Nom', type: 'text', required: true }, { name: 'is_active', label: 'Actif', type: 'bool' }] },
  { name: 'stream-sources', title: 'Sources vidéo', min: 'admin', write: 'admin', columns: ['id', 'match_id', 'protocol', 'priority', 'requires_plan', 'is_active'],
    note: 'Seules des sources autorisées (partenaires, flux publics, diffuseurs avec droits). Ajoutez ensuite un droit de diffusion pour chaque source : sans licence documentée, aucun flux n’est servi.',
    fields: [{ name: 'match_id', label: 'ID du match', type: 'text', required: true }, { name: 'provider_id', label: 'ID fournisseur vidéo', type: 'text', required: true }, { name: 'protocol', label: 'Protocole', type: 'select', options: ['hls', 'dash', 'external_link'], required: true }, { name: 'url', label: 'URL (https)', type: 'text', required: true }, { name: 'drm_scheme', label: 'DRM (si officiel)', type: 'text' }, { name: 'priority', label: 'Priorité', type: 'number' }, { name: 'requires_plan', label: 'Abonnement requis', type: 'select', options: tiers }, { name: 'is_active', label: 'Actif', type: 'bool' }] },
  { name: 'broadcast-rights', title: 'Droits de diffusion', min: 'admin', write: 'admin', columns: ['source_id', 'allowed_countries', 'blocked_countries', 'valid_until', 'license_reference'],
    note: 'La référence de licence est obligatoire. Pays autorisés vide = tous les pays hors liste de blocage.',
    fields: [{ name: 'source_id', label: 'ID de la source', type: 'text', required: true }, { name: 'allowed_countries', label: 'Pays autorisés (SN, FR…)', type: 'list' }, { name: 'blocked_countries', label: 'Pays bloqués', type: 'list' }, { name: 'valid_from', label: 'Valide à partir du', type: 'datetime' }, { name: 'valid_until', label: 'Valide jusqu’au', type: 'datetime' }, { name: 'license_reference', label: 'Référence de licence', type: 'text', required: true }] },
  { name: 'plans', title: 'Offres et tarifs', min: 'admin', write: 'admin', columns: ['code', 'name', 'interval', 'price_cents', 'currency', 'duration_days', 'max_devices', 'is_active'],
    note: 'Une offre n\u2019est proposée aux visiteurs que si elle est active ET tarifée (prix > 0). Prix en centimes : 2500 XOF = 250000. Aucun paiement réel n\u2019est actif tant qu\u2019un fournisseur n\u2019est pas configuré.',
    fields: [{ name: 'code', label: 'Code', type: 'text', required: true }, { name: 'name', label: 'Nom', type: 'text', required: true }, { name: 'interval', label: 'Période', type: 'select', options: tiers, required: true }, { name: 'price_cents', label: 'Prix (centimes)', type: 'number', required: true }, { name: 'currency', label: 'Devise (XOF)', type: 'text' }, { name: 'duration_days', label: 'Durée (jours)', type: 'number' }, { name: 'max_devices', label: 'Appareils max', type: 'number' }, { name: 'description', label: 'Description', type: 'text' }, { name: 'features', label: 'Avantages (séparés par ;)', type: 'textlist' }, { name: 'sort_order', label: 'Ordre d\u2019affichage', type: 'number' }, { name: 'is_active', label: 'Active', type: 'bool' }, { name: 'is_premium', label: 'Premium', type: 'bool' }] },
  { name: 'subscriptions', title: 'Abonnements', min: 'admin', write: null, columns: ['user_id', 'plan_id', 'status', 'payment_provider', 'started_at', 'ends_at'], fields: [] },
  { name: 'payments', title: 'Paiements', min: 'admin', write: null, columns: ['user_id', 'plan_id', 'amount_cents', 'currency', 'provider', 'status', 'created_at', 'paid_at'], fields: [],
    note: 'Un paiement n\u2019active un abonnement que lorsque le backend l\u2019a confirmé. Fournisseur « simulated » = paiement de test.' },
  { name: 'devices', title: 'Appareils', min: 'admin', write: null, columns: ['user_id', 'platform', 'label', 'last_seen_at'], fields: [] },
];
