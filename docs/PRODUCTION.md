# SPORTORA — Mise en production

État au moment de l'écriture : ce qui est **vérifié** est indiqué comme tel ; le reste est **à valider** avant d'ouvrir au public.

## 1. Composants

| Composant | Rôle | Image / commande |
|---|---|---|
| API NestJS (`apps/api`) | scores, droits vidéo, espace utilisateur, admin | `docker build -f apps/api/Dockerfile .` — port 3000 |
| Admin Next.js (`apps/admin`) | back-office | `docker build -f apps/admin/Dockerfile .` — port 3002 |
| Supabase (cloud) | Postgres, Auth, Storage, RLS | migrations `supabase/migrations/0001…0003` |
| App Flutter (`apps/mobile`) | web, Android, iOS, Android TV | `flutter build web --release --dart-define-from-file=env.json` |

Les Dockerfiles et le `docker-compose.yml` sont écrits mais **n'ont pas pu être exécutés** (le démon Docker ne démarre pas sur la machine de développement). La CI les construit au premier push : c'est la première vraie validation.

## 2. Variables d'environnement de l'API

| Variable | Production | Remarque |
|---|---|---|
| `NODE_ENV` | `production` | active HSTS et les contrôles ci-dessous |
| `SUPABASE_URL` | URL du projet | |
| `SUPABASE_SERVICE_ROLE_KEY` | **clé secrète** | uniquement dans le gestionnaire de secrets de l'hébergeur, jamais dans une app ou un dépôt |
| `CORS_ORIGINS` | domaines exacts (admin, web) | **obligatoire** : l'API refuse de démarrer sans |
| `GEO_MODE` | `header` | `profile` est **refusé** en production (le pays déclaré permettrait de contourner les restrictions territoriales) |
| `TRUST_PROXY` | nombre de proxys devant l'API (1 en général) | nécessaire pour que la limitation de débit voie la vraie IP |
| `AUTO_SYNC` | `on` sur **une seule** instance | voir §5 |

Contrôlé par les tests : `apps/api/src/config/env.spec.ts`.

## 3. Pays de l'utilisateur (restrictions de droits)

En production le pays est lu dans un en-tête posé par votre proxy/CDN (`cf-ipcountry` chez Cloudflare, etc.). **L'API doit n'être joignable qu'à travers ce proxy**, sinon un client pourrait forger l'en-tête. À configurer côté infrastructure : non vérifié ici.

## 4. Sécurité — état

Vérifié sur l'API réelle (script `apps/api/test/prod-check.mjs`) :
- en-têtes de sécurité (nosniff, DENY, CSP stricte, pas de `X-Powered-By`) ;
- routes protégées → 401 sans jeton (403 pour un utilisateur ordinaire sur l'admin : couvert par `test/e2e-admin.mjs`) ;
- limitation de débit (429) ;
- charge modeste (200 requêtes, concurrence 20) : aucune erreur 5xx, p50 ≈ 2 ms avec le cache de 5 s, p95 ≈ 3,5 s sur les premières requêtes non cachées (cache froid) — **pas un test de charge à l'échelle** ;
- `/health` et `/health/ready` (la seconde interroge la base) sans authentification.

Déjà en place avant cette étape : RLS sur les 17 tables, filtrage par `user.id` côté API, rôles hiérarchiques, journal d'audit des écritures admin, `npm audit` sans faille de production.

**À faire avant ouverture publique**
1. Faire pivoter la clé secrète Supabase (elle a transité dans une conversation de développement).
2. Supprimer les comptes et données de test (`apps/api/.env.test` liste leurs identifiants).
3. Activer la confirmation d'e-mail et les limites anti-abus dans Supabase Auth ; ajouter un CAPTCHA à l'inscription.
4. Héberger `hls.js` soi-même (aujourd'hui chargé depuis un CDN dans `apps/mobile/web/index.html`).
5. Test de pénétration externe ; sauvegardes Supabase (PITR) ; alertes.

## 5. Synchronisation des scores et des chaînes

L'API lance elle-même ses tâches (scores toutes les 60 s, chaînes toutes les 3 h). Avec plusieurs instances, chacune ferait le travail : mettre `AUTO_SYNC=off` partout sauf une instance (ou passer à un verrou distribué, ex. `@nestjs/locks`).

Les données de scores viennent de l'API publique ESPN, **non officielle et sans garantie** ; prévoir un contrat avec un fournisseur commercial (ex. Sportradar, API-Football) avant un lancement commercial. Les fournisseurs sont des adaptateurs interchangeables : `apps/api/src/sports-data/`.

## 6. Vidéo et droits

Seuls sont diffusés : les flux déclarés avec une référence de licence et des territoires autorisés, et la liste blanche de chaînes gratuites officielles (`channels.service.ts`). Aucune protection (DRM, territoire) n'est contournée. Les matchs sous droits de diffuseurs payants affichent scores + lien officiel.

## 7. Paiements

**GOAL API** : `GOAL_API_KEY` (secret serveur uniquement) ; voir `docs/GOAL_API.md` (quota, live, licence à valider). Migration `0006_goal_api.sql`.

**Non activés.** Aucune intégration de paiement réel (Wave, Orange Money, cartes) : elle exigera vos identifiants marchands et votre validation. Le parcours Premium complet existe en paiement de TEST (`PAYMENTS_MODE=simulated`, jamais par défaut en production) : voir `docs/PREMIUM.md`. Migration à appliquer : `0005_premium.sql`.

## 8. Déploiement type

1. Appliquer les migrations dans Supabase (SQL Editor ou CLI).
2. Construire et pousser les images (`api`, `admin`) ; injecter les secrets.
3. Placer un proxy/CDN avec TLS devant l'API (en-tête pays, `TRUST_PROXY=1`).
4. Vérifier `GET /health/ready` → `{"status":"ok","db":true}`.
5. Créer le premier administrateur : s'inscrire, puis `update profiles set role='super_admin' where …` dans le SQL Editor.
6. Publier l'app web (`build/web`) sur un hébergement statique ; builds Android/iOS selon les stores.

## 9. Pas encore fait

Notifications FCM, paiements simulés, statistiques d'usage, build Android (licences SDK à accepter : `flutter doctor --android-licenses`), DRM, tests de charge à grande échelle.

## 7. Déploiement de l'API sur Render

Fichiers : `render.yaml` (blueprint) et `apps/api/Dockerfile`. **Non testé ici** : le démon Docker de la machine de développement ne répond pas, et rien n'a été créé chez Render. Le premier déploiement est la première vraie validation.

**Étapes (à faire par vous, dans le tableau de bord Render)**
1. Render > *New* > *Blueprint* > choisir le dépôt GitHub `Sportora` (branche `master`). Choisir la région avant de valider (non modifiable ensuite).
2. Saisir les 4 secrets demandés : `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (utilisez la **nouvelle** clé, voir §4), `CORS_ORIGINS`, `GOAL_API_KEY`.
3. Vérifier `https://<service>.onrender.com/health` puis `/health/ready` (interroge la base).
4. *Settings > Custom Domains* : ajouter `api.<votre-domaine>` et créer chez votre registrar l'enregistrement DNS que Render indique. Le HTTPS est géré par Render.
5. Dans l'app : `"API_BASE_URL": "https://api.<votre-domaine>/v1"` dans `apps/mobile/env.json`, puis reconstruire.

**Points d'attention**
- **Plan payant obligatoire** : le plan gratuit s'endort, ce qui coupe la synchro GOAL et le direct.
- **Une seule instance** (`AUTO_SYNC=on`). Pour en avoir plusieurs, mettre `AUTO_SYNC=off` sur les autres (§5).
- **Pays de l'utilisateur** : `GEO_MODE=header` lit `cf-ipcountry`. À vérifier chez Render que cet en-tête est bien transmis. S'il est absent, le pays est inconnu et les flux soumis à territoire sont **refusés** (comportement sûr, mais à contrôler avant ouverture).
- **IPTV** : les IP sortantes de Render sont partagées entre clients. Elles ne conviennent pas pour la liste d'IP autorisées du panel (voir `docs/IPTV.md`) : prévoir un petit VPS à IP fixe pour le relais IPTV.
- Les secrets ne vont jamais dans Git ni dans l'app (`.env` est ignoré).
