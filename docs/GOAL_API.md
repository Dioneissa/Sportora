# Intégration GOAL API (plan gratuit)

Première source de données **football** officielle (clé API) de Sportora. ESPN reste un repli non officiel (désactivé en production sans accord explicite), uniquement pour les championnats que GOAL ne suit pas.

## Limites du plan Free (respectées par le code)
| Limite | Valeur | Où c'est appliqué |
|---|---|---|
| Requêtes REST | 1 000 / jour (jour UTC) | `src/goal/quota.ts`, `goal.client.ts` |
| Clé | 1, **jamais** dans l'app / le web | variable serveur `GOAL_API_KEY` uniquement |
| WebSocket | 1 connexion, 25 matchs | `goal-live.service.ts`, `live-selection.ts` (plafond dur 25) |
| Webhook | 1 (non utilisé : nécessite un hôte public) | — |
| Historique | 5 ans | — |

## Architecture
- **Un seul point d'entrée** : `GoalClient`. Cache mémoire par chemin, une seule requête pour N appels simultanés identiques, comptage persistant du quota (`provider_quota_usage`), réalignement sur `X-RateLimit-Remaining`, arrêt sur 429, suspension sur 401.
- **Réserves de quota par priorité** : `critical` (jeton WebSocket) tant qu'il reste > 15 ; `high` (détail d'un match ouvert, live) > 100 ; `normal` (calendriers, classements, effectifs) > 250 ; `low` (buteurs, fiches équipes, vidéos) > 500. Une tâche secondaire ne peut donc jamais priver le live. Plafond théorique du jour : 985 requêtes.
- **Aucune requête par utilisateur** : calendriers, classements (général/domicile/extérieur), buteurs et fiches équipes sont **écrits en base** par `GoalSyncService` ; l'API publique ne fait que lire. Mesuré : 100 lectures utilisateurs = 0 requête GOAL. Seuls le détail d'un match (cache 20 s, partagé) et le face-à-face (cache 24 h) déclenchent un appel.
- **Cadences par compétition suivie** : calendrier/résultats 60 min, classements 3 h, buteurs 6 h, équipes 24 h ≈ 36 requêtes/jour/ligue ⇒ ~15 ligues suivies tiennent dans le quota avec le détail des matchs.
- **Live** : une connexion WebSocket (ouverte seulement s'il y a des matchs à suivre, fermée après 10 min sans match), abonnée à ≤ 25 matchs choisis par : en cours > priorité admin de la compétition > boost admin du match > nombre de favoris (équipes + compétition) > heure. Les `match_update` sont écrits dans `matches` ; l'API Sportora les redistribue (cache 5 s) — les applications ne se connectent jamais à GOAL. Repli : si le WebSocket est coupé, lecture REST du calendrier du jour (priorité haute, 1 requête/ligue/2 min, toujours bornée par le quota).
- **Identifiants** : `competitions/teams/matches.external_ids.goal` = identifiant GOAL (cuid, stable). Les équipes sont rapprochées par identifiant puis par nom normalisé (sans accents/FC/AFC…), jamais par ressemblance approximative. Un match d'un autre fournisseur de même affiche et ±12 h est fusionné.
- **ESPN** : un championnat suivi via GOAL n'est plus alimenté par ESPN (`goalOwnedEspnKeys`). Les matchs ESPN antérieurs de la fenêtre synchronisée qui ne correspondent à aucun match GOAL sont retirés (sauf s'ils ont des flux rattachés), pour ne pas afficher deux calendriers contradictoires.
- **Données manquantes** : jamais inventées. Champs texte vides → `null` ; l'application affiche « Non disponible ». Les sections non fournies sont signalées dans `coverage`.

## Configuration
`apps/api/.env` (jamais commité) : `GOAL_API_KEY=gapi_…`. Optionnel : `GOAL_ENABLED=off`, `GOAL_LIVE=off`, `GOAL_DAILY_QUOTA=1000`.
Migration à appliquer : `supabase/migrations/0006_goal_api.sql`.

## Administration (rôle `admin`)
| Route | Rôle |
|---|---|
| `GET /v1/admin/goal/status` | quota utilisé/restant, état du WebSocket, dernier cycle, compétitions suivies |
| `POST /v1/admin/goal/track` `{goalLeagueId, priority, espnKey?}` | suit une ligue GOAL (1 requête) ; rattachée à la compétition ESPN équivalente seulement si le pays correspond |
| `POST /v1/admin/goal/untrack/:id` | arrête le suivi |
| `POST /v1/admin/goal/sync?force=1` | cycle immédiat |
| `POST /v1/admin/goal/matches/:id/boost` `{boost}` | priorité d'un match pour les 25 places live |

Routes publiques ajoutées : `GET /v1/teams/:id/squad`, `/players/:id`, `/matches/:id/videos`, et `/competitions/:id/scorers` (réelles).

## Couverture réelle constatée (compte gratuit, 5 déc. 2026)
Classements, buteurs (+ passes), calendriers, résultats, compositions, événements, cartons, remplacements, statistiques d'équipe, face-à-face : **fournis**. Statistiques individuelles par match, arbitre/stade selon les matchs : partiels. Le Sénégal n'a que la Ligue 1 ; les effectifs peuvent être très incomplets (ex. 2 joueurs pour une équipe) — affichés tels quels.

## Vidéos
Les « résumés » (highlights) sont des **liens externes** (YouTube…) ouverts hors de l'application : pas un direct, pas hébergés ni re-diffusés par Sportora.

## ⚠️ À valider avant la mise en production commerciale
Les conditions de GOAL API concernant la **redistribution commerciale** des données, des logos d'équipes/compétitions et des vidéos, et l'usage dans une application de streaming payante (Premium), ne sont pas tranchées par la documentation. Obtenez une confirmation écrite (legal@goal-api.com) avant de lancer. D'ici là, utilisation de développement/test uniquement. Les logos sont référencés par URL (non copiés).
