# Lecteur IPTV et activation par appareil

Migration `0010_device_activations.sql` (**fichier écrit ; à appliquer à Supabase**). Code : `apps/api/src/player/`. Tests : `player.spec.ts` (24 tests, dont les 10 scénarios obligatoires).

## Principe
SPORTORA est un **lecteur IPTV** (Xtream Codes et M3U). L'administrateur attache à un **appareil** une **connexion** (Xtream ou M3U) et une durée ; l'appareil reçoit alors automatiquement chaînes, catégories, films, séries et programme TV selon ce que la source fournit. Aucune référence de licence SPORTORA n'est exigée pour ces sources ; les restrictions de pays sont **facultatives** (vide = aucune). Les tables et données historiques (modules de droits par chaîne) sont conservées, rien n'est supprimé.

## Appareil
- Première ouverture : l'application génère un Device ID, le serveur renvoie une **clé secrète une seule fois** (seule son empreinte SHA-256 est stockée) et un **code d'activation** `XXXX-XXXX` à donner au revendeur. Authentification : `X-Device-Id` + `X-Device-Secret`.
- **Adresse MAC** : renseignée par l'administrateur seulement si réellement connue. Elle n'est jamais lue ni inventée (les systèmes récents la masquent) ; « Non disponible » sinon.
- L'activation ne dépend d'**aucun compte client**.

## Statuts (calculés à chaque requête, horloge du serveur ; aucune tâche planifiée)
`new` · `scheduled` · `trial_active` · `trial_expired` · `subscription_active` · `subscription_expired` · `suspended` · `revoked` · `blocked`.

## Actions d'administration (toutes historisées dans `activation_events`)
Activer (test, mensuel 30 j, trimestriel 90 j, annuel 365 j, durée personnalisée) · prolonger · renouveler (repart de la fin actuelle) · suspendre · réactiver · révoquer · transférer vers un nouvel appareil · lier/délier un appareil (`max_devices`). Un appareil n'a qu'une activation vivante (index unique).

## Test automatique
Réglages `app_settings.device_trial` (désactivé par défaut) : durée, connexion, bouquet, plafond souple par IP (empreinte salée). « Obtenir mon test » = un clic, un seul test par appareil, refusé si l'appareil a déjà eu un abonnement. L'administrateur peut aussi attribuer un test ou un abonnement directement.

## Connexions et sécurité
- Identifiants Xtream et URL M3U (ou fichier M3U importé) : chiffrés **AES-256-GCM** côté serveur (clé `IPTV_SECRET_KEY`, liée à l'id de la connexion), jamais renvoyés par l'API, jamais journalisés (`redact`), jamais dans l'application.
- La création exige la case « source autorisée » (enregistrée avec l'administrateur et l'heure). Protection SSRF sur toute requête sortante.
- L'application reçoit uniquement une **URL de lecture temporaire** signée (HMAC) ; expiration, suspension, révocation et transfert sont revérifiés à chaque rafraîchissement de playlist (cache 5 s) : un jeton déjà émis ne survit pas à la coupure.

## Architecture de lecture : comparatif
| Option | Principe | Avantages | Limites / coût |
|---|---|---|---|
| A. Tout par notre serveur | playlists et segments relayés | identifiants protégés, contrôle total, coupure immédiate | bande passante ≈ 0,9 Go/h/spectateur à 2 Mb/s (1,8 Go/h à 4 Mb/s) à payer |
| B. Tout direct (URL fournisseur dans l'app) | le client appelle le panel | coût serveur nul | **identifiants exposés au client** : refusé |
| **C. Hybride (retenu)** | playlists toujours par le serveur ; segments directs seulement si https, sans identifiant dans l'URL, hors playlist imbriquée (`delivery = auto`) ; sinon relayés | identifiants jamais exposés, trafic réduit quand c'est sûr | la plupart des panels Xtream sont en http : ils restent relayés (le mobile refuse le http clair par défaut) |

Films/épisodes : route `m/:token/:name` avec passage des `Range` (avance rapide). M3U et navigateur web : relais complet.

## Coûts d'infrastructure (estimations, **à vérifier** auprès des hébergeurs)
Le plan gratuit Render ne convient pas à de la vidéo relayée (mise en veille, bande passante limitée). Pour le relais prévoir un **VPS avec trafic illimité ou très large**. Ordre de grandeur de la bande passante : 100 spectateurs simultanés × 2 Mb/s ≈ 200 Mb/s ≈ 90 Go/h ; 1 000 × 2 Mb/s ≈ 900 Go/h. Supabase gratuit suffit au début (les catalogues ne sont pas copiés en base, seulement gardés 10 min en mémoire).

## Limites assumées
- Pas de service push : synchronisation à l'ouverture, au retour au premier plan et en reprise espacée (20 s à 5 min) tant que le serveur est injoignable.
- Clé de l'appareil en `SharedPreferences` (non chiffré) ; un coffre sécurisé du système serait préférable.
- EPG : Xtream (`get_short_epg`) seulement ; EPG XMLTV d'un M3U non lu → « Non disponible ».
- Les droits d'appareil ne sont pas fusionnés avec le catalogue historique par compte (chaînes TV sous licence) : deux parcours distincts.

## Offres IPTV, paiement et playlists externes (trois parcours indépendants)

Les trois parcours partagent un seul moteur (`ActivationService.create`) : appareils, accès calculé à la requête, expiration, relais sécurisé. Ils ont chacun leur interface.

| Parcours | Interface admin | Source de l'activation |
|---|---|---|
| A. Test automatique + abonnement payant | « Offres IPTV » | `trial_auto`, `payment` |
| B. Activation manuelle d'une connexion enregistrée | « Activations IPTV », « Connexions et bouquets » | `admin` |
| C. Activation directe d'une playlist externe | « Activation directe » | `external` |

### C. Playlist externe
- L'admin colle une ligne Xtream (serveur, identifiant, mot de passe) ou une URL/fichier M3U d'un panel externe, coche que la source est autorisée, puis « Vérifier ».
- La playlist est testée chez le fournisseur **avant** tout stockage (échec = rien n'est enregistré), puis chiffrée (AES-256-GCM) dans `external_playlists`, hors du catalogue des connexions (migration `0012`).
- Identification de l'appareil : Device ID, code court ou MAC (un seul suffit). Plans : test, mensuel, trimestriel, annuel, personnalisé, dates facultatives.
- Opérations (toutes historisées dans `activation_events`, sans identifiants) : prolonger, renouveler, suspendre, réactiver, révoquer (efface les identifiants chiffrés et invalide les jetons de lecture), remplacer la playlist, transférer vers un autre appareil.
- Sécurité : blocage SSRF des destinations privées, identifiants jamais renvoyés au front ni journalisés, aucun contournement de DRM.

### Limites
Pas de lecture automatique de la MAC (navigateur, iOS, Android récent) ; EPG limité aux sources Xtream ; pas de fournisseur de paiement réel (`PAYMENTS_MODE=simulated|off`) ; secret d'appareil stocké dans SharedPreferences ; démonstration réalisée sur un fournisseur local factice (tests D1–D7), pas sur un panel réel.

### Activation par code unique (revendeur)
Le code court affiché dans l'onglet IPTV (`XXXX-XXXX`, 8 caractères tirés au hasard, lié à un seul appareil) sert à l'activation manuelle avec une playlist externe (admin « Activer par code »).
- **Stabilité** : le code d'un appareil n'expire jamais et n'est jamais régénéré par un build, une mise à mise à jour, un redémarrage ou une synchronisation (migration 0015 : plus de date d'expiration). Il ne change qu'une fois consommé.
- **Usage unique** : l'activation remplace atomiquement le code de l'appareil (compare-and-swap) ; l'ancien passe dans `retired_activation_codes` (« utilisé ») et ne désigne plus jamais d'appareil. Une erreur avant la validation finale (playlist invalide, durée incorrecte…) ne consomme pas le code ; deux requêtes simultanées : une seule réussit.
- **Appareil** : tant qu'une activation est en cours le code n'est plus renvoyé ni affiché ; le code affiché après expiration/révocation est celui émis à la consommation ; l'historique d'essai suit l'appareil (un seul essai par appareil, quel que soit le code).
- **Identité** : le Device ID est généré une fois au premier lancement et conservé localement (`SharedPreferences`). Sur Chrome le stockage dépend de l'adresse : toujours lancer avec un port fixe (`--web-port 3001`), sinon chaque lancement est un nouvel appareil. **Empreinte matérielle** (migration 0016, `device_fingerprints`) : l'app envoie un identifiant plateforme (Windows : identifiant machine Windows via device_info_plus ; Android/Android TV : ANDROID_ID ; iOS : identifierForVendor ; web : aucun). Le serveur ne garde que son HMAC. Les valeurs absentes, trop courtes ou connues comme factices (ex. `9774d56d682e549c`) sont ignorées. Un appareil réinstallé (nouveau Device ID, même empreinte) est signalé « réinstallation probable de X » à l'administrateur, sans reprendre l'ancienne clé secrète, et ne reçoit jamais un second essai (historique par empreinte + registre durable des essais). L'adresse IP ne limite les essais que pour les appareils SANS empreinte ; le navigateur n'a pas d'essai automatique. Le transfert d'une activation (« Transférer ») ne réinitialise jamais l'historique : si l'ancien appareil a consommé un essai, le nouveau est marqué comme tel. **Limites** : un client modifié peut falsifier l'identifiant ; une réinitialisation d'usine, une réinstallation de Windows ou (iOS) la suppression de toutes les apps de l'éditeur renouvellent l'empreinte ; flutter_secure_storage (Trousseau iOS) n'est pas utilisé car il impose les composants ATL de Visual Studio pour compiler Windows.
- **Historique** : événement `code_used` avec le code masqué (`****-JZJC`) ; jamais le code complet.
- Les autres parcours (test automatique, paiement, connexions enregistrées, activation par Device ID/MAC) ne consomment pas le code. Migration `0013`.

### Test gratuit fourni par le panel (ELG)
Réglage « Offres IPTV → Test gratuit automatique → Source : Panel ». À chaque « Obtenir mon test gratuit » éligible, le serveur appelle l'API développeur du panel (`action=user&type=create`, package et modèle choisis dans l'admin, ex. package « EAGLE_24HOURS », 0 crédit), vérifie la ligne reçue, la chiffre dans `external_playlists` et active l'appareil (`source = trial_auto`, `kind = trial`). Le code d'activation du revendeur n'est pas touché.
- Configuration serveur : `ELG_API_KEY` (obligatoire, jamais exposée), `ELG_API_URL` (facultative, défaut `http://api.elg-26.com/api/dev_api.php`). Sans clé, l'écran affiche « test non configuré » (pas de bouton).
- Garanties : une seule ligne par appareil (états `used`/`active`, verrou anti double clic) ; en cas de refus/panne du panel, aucun test n'est consommé et l'appareil peut réessayer ; la clé n'est ni journalisée ni renvoyée.
- Limite : l'API du panel est en HTTP et la clé voyage en paramètre d'URL (contrainte du panel). Une ligne créée chez le panel mais inutilisable côté SPORTORA est tracée (`trial_failed`) pour suppression manuelle dans le panel.
