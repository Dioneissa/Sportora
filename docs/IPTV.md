# Module IPTV — architecture proposée (à valider)

**État : préparation.** Rien n'est connecté : aucun panel réel, **aucune migration 0007**, aucun contrôleur enregistré. Sont prêts : les interfaces, le contrat d'adaptateur, la logique pure et ses tests (`apps/api/src/iptv/`). Le panel réel sera branché d'après sa documentation officielle.

## 1. Principes
1. **Multi-panels** : `IptvPanelAdapter` (contrat) + `PanelRegistry`. Un fournisseur = un fichier d'adaptateur ; le reste ne connaît que le contrat.
2. **Jamais d'activation fictive** : sans réponse valide du panel, l'essai passe en `failed` (ne consomme pas le droit) et l'utilisateur voit une erreur.
3. **Secrets** : jamais dans Flutter, les réponses API, les journaux ni les erreurs. Type `Secret` (non affichable), `redact()` systématique, chiffrement AES-256-GCM (`SecretBox`, clé `IPTV_SECRET_KEY` hors base, secret lié à son contexte).
4. **Réutilisation** : niveau Premium existant (`PlanTier`) et moteur de droits `checkAccess` (pays autorisés/bloqués, validité, **licence obligatoire**) appliqué **par chaîne**.
5. **Aucune correspondance match ↔ chaîne devinée.**

## 2. Contrat de l'adaptateur (`adapter.ts`)
`healthCheck · listBouquets · listChannels · createTrial(idempotent sur externalRef) · getAccount · extend · disable · resolvePlayback`. `capabilities` indique ce que le panel sait faire (un appel non supporté échoue explicitement). Erreurs typées `PanelError(code)` : `unreachable · auth · rejected · rate_limited · unsupported · not_found · invalid_response`.

`resolvePlayback` renvoie `exposure` : **`tokenized`** (jeton court, redirection possible) ou **`credentialed`** (identifiants dans l'URL ⇒ **relayée par le backend**, jamais transmise au client). *Inconnue tant que je n'ai pas la doc du panel* : un relais consomme de la bande passante serveur.

## 3. Modèle de données proposé (SQL de référence, non appliqué)
```sql
iptv_panels(id, name, adapter, base_url, config jsonb, secrets_cipher text, is_active, last_health_at, last_health_ok)
iptv_bouquets(id, panel_id, ext_id, name, is_trial bool)           -- is_trial : accessible pendant l'essai (choix admin)
iptv_categories(id, panel_id, ext_id, name, is_sport bool)
iptv_channels(id, panel_id, ext_id, name, category_id, logo_url, is_active, unique(panel_id, ext_id))
iptv_channel_bouquets(channel_id, bouquet_id)
iptv_channel_rights(channel_id, allowed_countries text[], blocked_countries text[], valid_from, valid_until, license_reference)  -- sans licence : refus
iptv_plan_bouquets(plan_id, bouquet_id)                            -- bouquets inclus dans chaque offre Premium
iptv_trial_rules(id=1, enabled, duration_minutes, max_connections, max_per_user, max_per_device, max_per_phone,
                 require_account, require_verified_phone, cooldown_days, max_per_ip_per_day)
iptv_trials(id, panel_id, user_id, device_id, phone_hash, ip_hash, status pending|active|expired|failed, failure_code, created_at, expires_at,
            converted_plan_id null, converted_at null)
   -- index UNIQUE partiel sur (user_id), (device_id), (phone_hash) WHERE status IN ('pending','active') : verrou anti double activation
iptv_accounts(id, trial_id null, user_id, panel_id, panel_account_id, credentials_cipher, expires_at, status, bouquet_ids)
iptv_channel_rules(id, kind competition|team|broadcaster, competition_id, team_id, broadcaster_name, channel_id)
iptv_match_links(id, match_id, channel_id, valid_from, valid_until, created_by)       -- association manuelle
iptv_favorites(user_id, channel_id)
iptv_sessions(id, user_id, channel_id, started_at, last_heartbeat)                    -- connexions simultanées
iptv_events(id, kind, user_id, panel_id, detail text /* expurgé */, created_at)       -- activations + erreurs API
```
RLS : aucune table lisible par les clients (accès par l'API uniquement), sauf favoris propres. Numéros de téléphone : seulement l'**empreinte salée** (`phone_hash`) d'un numéro **vérifié par OTP** — la vérification OTP elle-même est à construire (fournisseur SMS à choisir).

## 4. Endpoints (`contracts.ts`, schémas zod)
**Utilisateur** : `GET /iptv/status` · `POST /iptv/trial/activate {confirm:true}` · `GET /iptv/channels?q&category&favorites` · `PUT|DELETE /iptv/favorites` · `GET /matches/:id/iptv-channels` · `POST /iptv/channels/:id/playback` (→ URL Sportora signée, courte) · `GET /iptv/stream/:token` (relais ou 302) · `POST /iptv/sessions/:id/heartbeat` · `DELETE /iptv/sessions/:id`.
**Admin (`MinRole('admin')`)** : `/admin/iptv/panels` (CRUD sans relecture des secrets, `/test`, `/sync`) · `/trial-rules` · `/bouquets` (marquer « essai ») · `/plan-bouquets` · `/channels` (+ `/rights`) · `/channel-rules` · `/match-links` · `/trials` · `/accounts` · `/events` · `/stats` (conversion essai → Premium).

## 5. Parcours utilisateur
1. Fiche d'un match en direct : championnat, équipes, score, heure, statistiques (existant) + bouton selon `matchCta` :
   - **A sans abonnement** → « ACTIVER MON ESSAI GRATUIT » (ou « Se connecter » si compte exigé).
   - **B essai actif** → « Regarder le match » (chaînes des bouquets d'essai).
   - **C Premium** → « Regarder le match » (bouquets de l'offre).
   - **Essai expiré** → offres Premium.
2. Confirmation explicite (`confirm:true`) → `TrialService.activate` : règles (`evaluateTrial`) → réservation atomique → `createTrial` chez le panel → identifiants chiffrés → réponse **sans identifiants**.
3. Chaînes proposées = `suggestChannels` : lien manuel admin, sinon règle explicite (compétition/équipe/diffuseur à égalité exacte) ; puis filtre bouquet de l'utilisateur + droits pays/licence/validité. Plusieurs chaînes légales = toutes listées. Aucune chaîne = message explicite, jamais une chaîne inventée.
4. Lecture : droits revérifiés **avant chaque lecture** (essai/offre actifs, bouquet, pays, limite de connexions), jeton signé 60 s, relais.
5. Expiration : tâche périodique `expireDue` désactive le compte chez le panel ; une panne du panel ne marque rien « expiré » (réessai au passage suivant). Prolongation : **Premium uniquement**, jamais pour un essai.

## 6. Prévention des essais multiples (`trial-policy.ts`)
Compte, appareil, numéro vérifié, historique (un essai `failed` ne compte pas), délai minimal, limite par empreinte IP/jour, essai déjà en cours. Un nouveau compte sur le même appareil est refusé. Verrou final = index unique en base (deux requêtes simultanées ⇒ un seul essai, testé).
**Limite honnête** : aucun dispositif n'est infaillible (réinstallation, nouveau téléphone + nouveau numéro). L'identifiant d'appareil actuel est généré par l'app ; une attestation (Play Integrity / App Attest) le durcirait.

## 7. Tests (`iptv.spec.ts` + `panels/elg26.spec.ts`, 64 tests)
Faux panel `testing/fake-panel.ts` et dépôt mémoire : **réservés aux tests**, exclus du build (`tsconfig.build.json`), l'import échoue si `NODE_ENV=production`. Couvrent : secrets jamais visibles, chiffrement, jeton, règles d'essai, 3 situations, association sans devinette, activation, double activation (y compris simultanée), panel en panne/rejet/réponse invalide, expiration (et panne à l'expiration), Premium, lecture, registre multi-panels, contrats.
Non testables ici : essai réel chez un panel, lecture d'une vraie chaîne, iOS, Android TV (adaptation télécommande/Leanback à faire dans Flutter).

## 8. Panel elg-26 (`src/iptv/panels/elg26.adapter.ts`)
Écrit d'après la documentation du panel (API revendeur v1.0) et des **réponses réelles** observées le 5/12/2026.

| | Statut |
|---|---|
| Packages (`id,name,credits,duration,duration_in,connections`), modèles (`id,title`), infos revendeur (`credits,reseller_dns`), refus « not enough credits » | **Vérifié** (réponses réelles) |
| Réponse de création réussie (`username,password,url`), réponse `user/info`, playlist, URL des flux | **Non vérifié** : documentation seule |
| Désactivation d'un compte, liste de chaînes par API, idempotence, HTTPS | **Absents** (HTTPS : ECONNRESET constaté ; clé API en clair sur HTTP → refusé en production sans `allowInsecureHttp`) |

- **Essai** : package 101 `EAGLE_24HOURS` (24 h, 1 connexion). La durée est celle du package : pour ce panel, l'admin **choisit un package**, pas un nombre de minutes. Bouquets = **modèles** (1028 LITE, 1029 ARABIC, 1030 FRENCH). Offres Premium : packages 109/110/111/10/112.
- **Seuil de crédits** : le panel refuse les essais sous **60 crédits** de solde (constaté : 56 → refus). L'adaptateur lit le solde (cache 5 min) **avant** toute réservation : sous le seuil, aucun essai n'est tenté, rien n'est consommé, l'utilisateur voit « Essais momentanément indisponibles ». Seuil réglable (`minTrialCredits`).
- **API non idempotente** : si la création n'a pas de réponse (délai/coupure), l'essai passe en `uncertain` (compté, **aucun réessai automatique** : une ligne existe peut-être ; l'admin la rapproche via la note `sportora:<id>` dans le panel). Connexion refusée/DNS = `unreachable` (réessai sans risque).
- **Pas de désactivation** : l'essai expire par la durée du package ; Sportora le marque expiré et **bloque toute lecture** immédiatement (les identifiants ne quittent jamais le serveur, flux relayé).
- **Plafond global d'essais par heure** (`maxTrialsPerHour`) : protège le solde contre un pic.
- **Expiration estimée** : l'API ne renvoie pas la date ; elle est déduite de la durée du package (à confirmer quand le format `info` sera vérifié).
- **Lecture** (`playback`) et **liste de chaînes** : désactivées (`unsupported`) tant que la ligne de test n'a pas été créée (nécessite ≥ 60 crédits).

## 9. Informations nécessaires pour continuer
Nom et **documentation officielle** de l'API du panel (création d'essai, statut, prolongation, désactivation, listes bouquets/chaînes, format des URL de lecture), mode d'authentification, clé de test **dans `.env` (jamais dans le chat)**, IP à autoriser, nombre de connexions par compte, et **preuve des droits de diffusion** par chaîne/pays (sans licence, `checkAccess` refuse la chaîne).
