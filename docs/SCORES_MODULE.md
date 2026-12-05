# Module scores, championnats et statistiques

Principe : **une donnée absente n'est jamais remplacée par une valeur inventée.** L'API renvoie une enveloppe `{state: ok|unavailable|error, source, fetchedAt, data}` ; chaque fiche de match porte des drapeaux `coverage` ; l'app affiche « non fourni par la source » quand une section manque, avec la source et l'heure de mise à jour.

## Routes (publiques, lecture seule)
| Route | Contenu |
|---|---|
| `GET /v1/competitions[?sport=&country=]`, `/competitions/:id` | liste / fiche |
| `GET /v1/competitions/:id/standings?scope=overall\|home\|away` | classement par groupe, zones, source |
| `GET /v1/competitions/:id/teams` | équipes vues dans les matchs synchronisés |
| `GET /v1/competitions/:id/scorers` | buteurs/passeurs (indisponible sans source) |
| `GET /v1/matches/:id/details` | chronologie, stats, compos, face-à-face, forme, stade |
| `GET /v1/schedule?date=AAAA-MM-JJ&tz=+2` | matchs d'un jour dans le fuseau du client |

Cache : fiche match en base (`match_details`), TTL 30 s en direct / 10 min avant le match, **définitive** une fois récupérée après la fin ; classement 10 min en mémoire ; appels identiques simultanés regroupés (un seul appel externe).

## Fournisseurs
- **ESPN (API publique non officielle)** : branché. Conditions d'utilisation non vérifiées → **désactivé en production** sauf `ALLOW_UNOFFICIAL_DATA=on` (voir `config/flags.ts`).
- **Football-Data.org / API-Football** : *non branchés* (clés requises, non testables ici). L'interface `DetailProvider` (`competition-data/types.ts`) est prête : un adaptateur à écrire, les écrans n'ont pas à changer.

## Ce qui est disponible (vérifié sur données réelles ESPN)
Classement général avec zones (Ligue des champions…), chronologie (buts, passeurs, cartons, remplacements), statistiques d'équipe (possession, tirs, tirs cadrés/bloqués, corners, fautes, hors-jeu, arrêts, passes, centres, tacles, interceptions, dégagements, précision calculée à partir des chiffres fournis), compositions et formation, face-à-face, forme, stade et affluence, score par période.

## Non disponible avec les sources actuelles (affiché comme tel)
xG, grosses occasions, attaques dangereuses, distance parcourue, arbitre (ESPN ne le donne pas), notes des joueurs, classements domicile/extérieur, meilleurs buteurs et passeurs, saisons précédentes, statistiques par mi-temps, joueurs d'une compétition. Basket/tennis/etc. : seules les données fournies sont montrées (score par période si présent) ; les statistiques individuelles n'apparaissent que si la source les envoie.

## Tests
`apps/api/src/competition-data/*.spec.ts` (réponses ESPN réelles enregistrées), `apps/api/test/e2e-competitions.mjs` (API + base réelles), `apps/mobile/test/competition_test.dart` (états chargement/indisponible/données).
