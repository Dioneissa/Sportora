# Audit du moteur IPTV et du lecteur SPORTORA (phase 1) + architecture proposée (phase 2)

Date : 2026-12-07. Audit en lecture seule : aucun code de lecture n'a été modifié pour ce document.
Sources lues : `apps/api/src/iptv/*`, `apps/api/src/player/*`, `apps/mobile/lib/widgets/{live_player,desktop_player}.dart`,
`apps/mobile/lib/services/failover.dart`, `apps/mobile/lib/screens/iptv_screen.dart`, journaux de l'API locale du 2026-12-07.

## 1. Ce qui est établi (preuves) et ce qui ne l'est pas

| Constat | Preuve | Origine |
|---|---|---|
| **HTTP 456** sur la ligne de test | Journal API : `amont refuse (1re demande) fournisseur=…elg-26.com statut=456`, 4 fois, dès le premier saut (aucune redirection) | **Fournisseur** (refus de la ligne ou de l'adresse d'où part la requête). Pas une erreur de SPORTORA. Cause exacte (ligne bloquée, limite de connexions, IP non autorisée) **non établie** : seul ELG peut la donner |
| Lenteur de démarrage ≈ 6–8 s | Mesures : ≈ 2 s par requête relayée (redirection vers une IP), 3 requêtes avant l'image | Fournisseur lent + relais en série |
| « Aucune source lisible » en mode direct sur Chrome | Aucune ligne de relais au moment de l'essai ; cause côté navigateur **non lue** (console non fournie) | Probable limite du navigateur (CORS du serveur de redirection) : **hypothèse** |
| Lecture sur Windows en mode direct | **Non testée** à l'heure de ce rapport (l'app vient de démarrer) | — |
| Android, Android TV, iOS | APK debug compilé seulement ; jamais lancé sur appareil. iOS impossible à compiler depuis Windows | — |

## 2. Défauts réels trouvés dans le code

### Lecteur Flutter
1. **Films et séries illisibles dans l'app.** L'API renvoie `protocol: 'progressive'` pour un film/épisode (`player.service.ts`). `protocolSupported` (`services/failover.dart`) ne connaît que `hls` et `dash` : tout le reste est écarté avec « format non pris en charge ». `iptv_screen.dart:248` passe ce protocole tel quel. Conséquence : la VOD ne peut pas démarrer, quel que soit le fournisseur. **Défaut de SPORTORA, certain.**
2. Deux lecteurs différents : `video_player`/Chewie sur le web, `media_kit` sur les plateformes natives. Deux piles de contrôle (qualité, audio, sous-titres) à maintenir ; Chewie n'expose ni piste audio ni sous-titres.
3. Aucun diagnostic côté app : seul le texte `provider_refused:NNN` du relais est reconnu (`_probeRefusal`). En mode direct (pas de relais) le code HTTP du fournisseur n'est jamais connu : l'utilisateur voit « Aucune source lisible » pour un DNS, un TLS, un 429 ou un 456.
4. Pas de piste audio, sous-titres ni choix de qualité ; pas d'EPG dans le lecteur ; pas de zapping dédié (hors télécommande Page↑/↓ entre *sources*, pas entre chaînes).
5. Le plafond d'ouverture est fixe (40 s) quel que soit le fournisseur.

### Relais (API)
6. **Un seul profil HTTP pour tous les fournisseurs** : User-Agent `VLC/3.0.20` codé en dur, pas de Referer, pas de cookies, pas d'en-têtes par fournisseur (`iptv-relay.service.ts`, `fetchUpstream`).
7. **Les options de lecture embarquées dans les M3U sont perdues** : `#EXTVLCOPT:http-user-agent` / `http-referrer` / `#KODIPROP` sont des lignes `#` ignorées par `m3u.ts`. Un fournisseur M3U qui exige un en-tête ne marchera jamais.
8. Pas de **mise en cache de la cible de redirection** : chaque requête repaie le saut (≈ 2 s).
9. Pas de **limite de concurrence** vers le fournisseur : un lecteur qui ouvre playlist + sous-playlist + segments peut dépasser la limite de connexions de la ligne (cause plausible de 429/456 — non vérifiée).
10. Réécriture HLS : correcte pour les `URI="…"` et les lignes média ; pas de gestion des `#EXT-X-MAP` relatifs hors attribut standard, ni des playlists > 2 Mo (refusées en 502).
11. DASH : relayé seulement pour les chaînes du catalogue historique (`index.mpd`), **pas** pour les connexions d'appareil (Xtream/M3U), qui ne produisent que HLS ou « media ».
12. Les erreurs amont sont ramenées à `502 + provider_refused:NNN` : DNS, timeout et TLS ne sont pas distingués ; ils sont journalisés comme « injoignable » avec un message court.
13. Le mode `direct` (ajouté) ne peut pas couper un flux déjà ouvert et expose l'URL de la ligne à l'app : choix assumé par l'utilisateur, opt-in par connexion.

### Adaptateurs
14. **Xtream** : client correct (catégories, flux, séries, EPG court, info de compte, URL de lecture). Manques : pas de `get_vod_info` / `get_simple_data_table`, pas de lecture d'`xmltv.php`, détails film (plot, cast, affiche HD) absents, **aucune lecture de `max_connections` pendant la lecture** pour expliquer un refus.
15. **M3U** : parseur simple. Limites : attributs entre apostrophes non lus, virgule du titre cherchée après le dernier guillemet (fragile si le titre contient `"`), `tvg-chno`, `catchup-*`, `radio`, `tvg-shift` ignorés ; classification film/série par l'URL seule ; **EPG XMLTV annoncé (`url-tvg`) mais jamais lu** (« non disponible »).
16. Catalogue : tout est chargé en mémoire par connexion et par type (TTL 10 min, 12 entrées). Pour une playlist de 100 000 entrées c'est lourd sur une petite instance (Render gratuit) ; la pagination n'existe qu'après chargement complet.

## 3. Ce que l'audit n'a PAS pu confirmer
- La cause du 456 (fournisseur, côté ELG).
- Le comportement sur Android, Android TV et iOS (non testés sur appareil).
- Le comportement de `media_kit` sur Windows avec le mode direct (test en cours).
- La console de Chrome pour le mode direct.

## 4. Architecture proposée (phase 2) — à valider avant d'écrire du code

Principe : **ne pas jeter l'existant qui fonctionne** (activation, abonnements, jeton HMAC, SSRF, chiffrement). On remplace les trois points faibles : profil HTTP unique, diagnostic absent, lecteur à deux piles.

### 4.1 Backend : `apps/api/src/iptv-engine/` (nouveau module, indépendant)
- `SourceProfile` (par connexion, chiffré comme les identifiants) : `userAgent`, `referer`, `headers[]` autorisés, `cookiePolicy`, `maxConcurrent`, `deliveryOrder` (`direct` → `relay`). Valeurs par défaut = comportement actuel (aucune régression). Alimenté par les `#EXTVLCOPT`/`#KODIPROP` du M3U et par un champ admin.
- `ProviderClient` : une seule porte HTTP vers le fournisseur (profil appliqué, redirections manuelles + SSRF déjà existants, limite de concurrence, cache de cible de redirection court).
- `Diagnose` : classe chaque échec dans une taxonomie fermée : `url_invalide`, `dns`, `timeout`, `tls`, `http_401/403/404/416/429`, `http_456_ou_specifique`, `connexions_depassees` (si `max_connections` connu), `format_non_supporte`, `hls_invalide`, `segment_indisponible`, `drm`, `fournisseur_indisponible`. Journal admin : étape + hôte + code, **sans** identifiants ni jetons (réutilise `redact`).
- Endpoint de diagnostic admin : « Tester cette chaîne » exécute les étapes (DNS → TLS → player_api → playlist → premier segment) et renvoie la première étape en échec. Aucune requête contournant une restriction : on constate, on ne force pas.
- Adaptateurs : `XtreamAdapter` (existant, complété : `get_vod_info`, XMLTV) et `M3uAdapter` (parseur durci, import par fichier, XMLTV, lecture en flux pour les grosses listes, index par groupe).
- Les trois parcours (catalogue, essai/abonnement automatique, playlist externe collée par l'admin) continuent de passer par `connectionId` : **aucune table ni logique d'activation modifiée**.

### 4.2 Stratégie de lecture (déjà amorcée)
1. `direct` si la connexion le demande et que la plateforme sait lire (media_kit natif ; web seulement si le fournisseur est lisible par le navigateur).
2. `relay` sinon, avec le profil du fournisseur et la concurrence limitée.
3. Si le fournisseur refuse : **message explicite avec le code**, jamais de faux succès.
En mode direct, l'app (pas le serveur) remonte le code HTTP/erreur du moteur de lecture vers `POST /player/report` (sans URL ni identifiants) pour que l'admin voie la cause.

### 4.3 Lecteur Flutter
- **Un seul moteur sur toutes les plateformes natives : `media_kit` (libmpv)**, déjà en place. Limites connues : APK ≈ +100 Mo (binaires libmpv), iOS à vérifier sur un Mac, DRM Widevine/FairPlay non pris en charge (les sources DRM restent écartées, jamais contournées).
- Web : `video_player` conservé (hls.js) car libmpv n'existe pas sur le web ; limité par CORS/contenu mixte, documenté dans l'écran admin.
- `PlayerController` commun (interface) : `open(source)`, pistes audio/sous-titres/qualité (via `media_kit`), état, erreurs typées (taxonomie 4.1), reprise, nettoyage du cycle de vie (`WidgetsBindingObserver`).
- Correctif immédiat indépendant : accepter `progressive` (MP4/MKV/TS) dans `protocolSupported`.
- EPG : bandeau « programme actuel / suivant » (Xtream `get_short_epg`, puis XMLTV pour M3U), zapping chaîne suivante/précédente dans la catégorie.

### 4.4 Ordre proposé (chaque étape livrable et testable seule)
1. **Correctif VOD** (`progressive`) + test. *Petit, risque faible.*
2. **Diagnostic** : taxonomie + journal admin + rapport d'erreur du lecteur en mode direct.
3. **Profil de source** + `ProviderClient` (UA/Referer/en-têtes/concurrence) + parsing `#EXTVLCOPT`.
4. **M3U durci** + XMLTV + grosses listes.
5. **PlayerController** unifié (pistes, EPG, zapping).
6. Tests réels sur appareils, puis documentation (`docs/PLAYER.md`, `docs/IPTV.md`).

### 4.5 Tests réels exigibles (rien à déclarer « validé » avant)
Xtream valide ; M3U distant ; M3U importé ; liste de 50 000+ entrées ; HLS ; DASH (si une source de test existe) ; redirections ; authentification ; XMLTV ; films/séries ; refus fournisseur (456/429) ; Android, Android TV, iOS ; zapping ; reconnexion après coupure.
**Prérequis que je ne peux pas fournir seul :** un compte de test valide (la ligne actuelle est refusée en 456), un appareil Android/Android TV, un Mac pour iOS, une source DASH autorisée.

## 5. Besoins d'hébergement et de bande passante
- `direct` : zéro bande passante vidéo côté SPORTORA.
- `relay` : toute la vidéo transite par l'API (≈ 3–6 Mbit/s par spectateur en SD/HD) ; l'offre gratuite de Render n'est pas adaptée à plus de quelques spectateurs simultanés.
- Mémoire : catalogue complet par connexion en RAM (voir 16) ; prévoir une instance ≥ 512 Mo pour de grosses listes.

## 6. Avancement (mis à jour 2026-12-07)

| Étape | État | Preuve |
|---|---|---|
| 1. Films/séries lisibles (`progressive`) | Fait, commité | Tests Flutter ; **lecture réelle non vérifiée** (ligne de test refusée en 456) |
| 2. Diagnostic des échecs | Fait, commité | Tests API et Flutter ; en lecture directe la cause n'est pas communiquée par le lecteur |
| 3. Profil de source (User-Agent, Referer, en-têtes, simultanéité, `#EXTVLCOPT`) | Fait, commité | Tests API (faux fournisseurs) ; **jamais testé contre un vrai fournisseur** |
| 4. M3U durci, guide XMLTV, grosses listes | Fait (voir ci-dessous) | Tests sur fichiers de test écrits pour l'occasion ; **aucune vraie playlist** |
| 5. Lecteur unifié (pistes, EPG, zapping) | Codé (voir ci-dessous) | Tests Flutter du zapping et du guide avec un faux lecteur ; **jamais lancé sur écran** (Windows, Android, Android TV, iOS) |
| 6. Tests réels multiplateformes, documentation | À faire | Exige compte de test, appareils Android/Android TV, Mac |

### Étape 4 — ce qui a changé
- Parseur M3U : attributs entre guillemets, apostrophes ou sans guillemets ; virgule du titre repérée hors guillemets ; `tvg-chno` ;
  plusieurs adresses XMLTV dans `url-tvg` ; lecture ligne à ligne (pas de copie du fichier en tableau) ; BOM et fins de ligne Windows.
- XMLTV (`player/xmltv.ts`) : lecture `.xml` et `.xml.gz` (signature, borne anti « bombe »), entités et CDATA, fuseaux ;
  seuls les programmes de la fenêtre [maintenant − 2 h ; + 36 h] sont conservés, au plus 60 par chaîne ; cache 30 min.
  Une chaîne M3U obtient son programme par `tvg-id` ; sans `tvg-id` ou sans guide : « non disponible » (jamais inventé).
- Catalogue : un seul chargement quand plusieurs demandes arrivent ensemble sur une grosse playlist (M3U, Xtream, guide).
- Mesures (machine de développement, données générées) : 120 000 chaînes lues en ≈ 1,6 s ; 150 000 programmes réduits en ≈ 1,8 s.

### Limites connues de l'étape 4
- Le catalogue reste entièrement en mémoire par connexion (pas de pagination côté fournisseur) : prévoir ≥ 512 Mo pour de très grosses listes.
- Pas de guide XMLTV pour Xtream (le `get_short_epg` du panel est utilisé) ; la classification film/série d'un M3U reste fondée sur l'URL.
- Le guide est téléchargé en entier une fois par 30 min et par connexion (jusqu'à 60 Mo reçus) ; le relais n'a pas de reprise partielle.

### Étape 5 — ce qui a changé
- Zapping : l'écran de lecture reçoit les chaînes déjà chargées de la liste ; boutons précédente / suivante (désactivés aux extrémités),
  touches Page↑/Page↓ et Chaîne +/− avec le lecteur natif (sur le web : Chaîne +/− seulement, Page↑/Page↓ y changent de source).
  Un lecteur neuf par chaîne : l'ancien est libéré avant l'ouverture du suivant.
- Lecteur natif (`media_kit`) : menus piste audio (si plusieurs) et sous-titres (si le flux en propose), pastille de définition (`1080p`) quand connue,
  OK/espace = pause, ↑/↓ = volume, libération de la connexion du direct quand l'application passe en arrière-plan (reprise au retour ; un film est mis en pause).
- Programme : « En cours » seulement si début et fin sont connus.

### Limites connues de l'étape 5
- Pas de choix manuel de la qualité (le moteur choisit la variante HLS) ; seule la définition reçue est affichée.
- Les menus audio / sous-titres sont posés sur la vidéo : ils disparaissent en plein écran.
- Le zapping ne parcourt que les chaînes déjà chargées (première page de 60, puis celles chargées par défilement).
- Les raccourcis clavier du lecteur et ceux de `media_kit` peuvent se superposer : non vérifié à l'écran.
- Non lancé sur un appareil : seuls des tests avec un faux lecteur (le moteur natif n'existe pas dans un test Flutter) et l'analyse statique ont été exécutés.
