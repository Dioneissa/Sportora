# Essai gratuit, abonnements et accès aux contenus

Migration `0009_access_trial.sql` (**fichier écrit ; à appliquer**). Code : `apps/api/src/access/`. Tests : `access.spec.ts` (21 tests, dont les 10 scénarios demandés).

## Principe
L'accès d'un client n'est **jamais stocké** : il est recalculé à chaque requête par `accountState()` (fonction pure) avec l'horloge du serveur, à partir de quatre faits : suspension, essai, abonnements, paiement en attente. À l'instant exact de fin d'un essai ou d'un abonnement, la requête suivante voit « expiré » : aucune tâche planifiée n'est nécessaire pour bloquer l'accès.

| Statut | Quand | Accès payant |
|---|---|---|
| `new` | compte créé, aucun essai ni abonnement | non |
| `trial_active` | essai en cours | oui (offre de l'essai) |
| `trial_expired` | essai terminé | non |
| `payment_pending` | paiement créé, non confirmé (24 h) | non |
| `subscription_active` | abonnement actif et non expiré | oui (offre souscrite) |
| `subscription_expired` | abonnement terminé | non |
| `suspended` | suspendu par un administrateur | non (lecture bloquée aussi pour les chaînes gratuites) |

Priorité : suspendu > abonnement actif > essai actif > paiement en attente > abonnement expiré > essai expiré > nouveau.

## Essai gratuit automatique
- **Désactivé par défaut.** Réglages (`app_settings`, clé `trial`) : activé, durée en **jours**, **offre** accessible pendant l'essai, plafond d'essais par IP et par jour. Seuls les comptes créés **après** l'ouverture de l'essai en reçoivent un ; un administrateur peut en accorder un à la main.
- `GET /v1/me/access` (appelé par l'app à chaque ouverture de session) démarre l'essai tout seul s'il est dû, de façon idempotente. Début et fin sont fixés par le serveur.
- **Anti-doublon** : appareil (`X-Device-Id`), e-mail normalisé (alias `+` et points Gmail), plafond souple par IP. Les signaux sont conservés **hachés et salés** (`ACCESS_HASH_SECRET`, sinon dérivé de la clé serveur), jamais en clair. Deux index uniques en base arbitrent les inscriptions simultanées.
- **Limite assumée** : sans vérification par SMS, changer d'appareil **et** d'adresse e-mail permet d'obtenir un autre essai. Un code SMS demande un fournisseur à choisir.

## Contenus de l'offre
Chaque offre a « inclut toutes les chaînes payantes » (comportement historique, par défaut) ou une liste précise (`plan_channels`). Une chaîne hors de l'offre reste fermée. Un essai ou un abonnement **ne contourne jamais** les droits : une chaîne sans licence valide, hors pays ou expirée reste fermée.

## Contrôle à la lecture (côté serveur)
- Catalogue, page chaîne, lecture, flux de match : niveau d'accès calculé par client **et par chaîne**.
- **Relais** : à chaque rafraîchissement de playlist, l'essai/abonnement/suspension du porteur du jeton est revérifié (cache 30 s). Un compte expiré ne lit plus, même avec un jeton encore valide ou une URL conservée.

## Direct : un seul parcours pour tous les sports
Moteur unique : `AccessService` (statut, essai, offre, suspension) + les moteurs de droits `classify`/`evaluateChannel` (licence, pays, dates) + `decideGate` (`access/gate.ts`), la seule fonction qui décide **quoi proposer** quand un contenu est autorisé dans le pays mais fermé pour le compte. Matchs de tous les sports, événements, compétitions et chaînes TV passent par le même code ; aucune règle par sport.

- `GET /v1/matches/:id/streams` renvoie `access.gate.state` : `open` · `login_required` · `trial_available` · `subscribe` · `not_included` · `suspended` · `unavailable`. Aucune URL n'est donnée tant que le serveur n'a pas validé droits, pays, offre et appareil.
- `GET /v1/trial/offer` (public) : l'essai est-il proposé ? `POST /v1/me/trial` : **un clic** = vérifier l'éligibilité, créer l'essai, fixer début/fin, ouvrir les droits. Refus explicites (déjà utilisé, appareil/e-mail déjà vus, essai fermé). Un compte plus ancien qui n'a jamais eu d'essai y a droit par ce clic ; l'essai automatique reste réservé aux nouveaux comptes.
- Application : sur un match **en direct** fermé, la fenêtre « Regarder ce match en direct sur SPORTORA ! » s'ouvre seule ; mêmes boutons sur les chaînes TV. « Obtenir mon test gratuit » → (création de compte si besoin) → essai créé → le serveur relit les droits → le lecteur apparaît sur la même page, sans retour à l'accueil. Essai terminé ou déjà utilisé : « Votre essai est terminé » + « S'abonner maintenant » uniquement.
- Pas de bouton d'essai quand rien n'est vendable (pas de licence, pays refusé) : l'essai n'est jamais consommé pour rien.

Limites : « disponibilité réelle de la source » = vérifiée à la lecture (le relais et la bascule automatique écartent une source qui ne répond pas), pas par sondage préalable.

## Paiement
L'abonnement n'est activé que par `activateFromPayment`, après confirmation **côté serveur** (transition `pending → paid`, idempotente). Aucun fournisseur de paiement réel (Wave, Orange Money, carte) n'est configuré : seul le mode **test** (`PAYMENTS_MODE=simulated`) et l'**activation manuelle** par un administrateur existent. Renouvellement : la nouvelle durée repart de la fin actuelle (aucun jour perdu) ; réactivation : nouvel abonnement après expiration.

## Administration (`/v1/admin/access/…`, chaque action est inscrite dans `audit_logs`)
`GET|PUT settings` · `GET users?status=&q=` (statut et dates de chaque client) · `POST users/:id/grant` (abonnement manuel, motif obligatoire) · `POST users/:id/trial` · `POST users/:id/suspend|unsuspend` · `GET|PUT plans/:id/channels`.

## Pas encore fait
Côté administration (fait) : page « Essai et offres » (`/acces` : activer l'essai, durée, offre, plafond IP, chaînes par offre) et page « Clients et statuts » (`/clients` : statut et dates, activation manuelle avec motif, essai accordé, suspension). Côté application (fait) : bandeau « Essai gratuit : X jours restants », « Votre essai est terminé » + « S'abonner maintenant », carte « Mon accès » dans Profil (statut, offre, début, fin), le tout lu depuis `GET /v1/me/access`. Statuts « paiement en attente » : fenêtre fixée à 24 h.

## Lecteur IPTV par appareil
L'activation par appareil (Xtream/M3U, code d'activation, test automatique, bouquets) est décrite dans [PLAYER.md](PLAYER.md). Classement des modules : **utiles et conservés** — essai/abonnements de compte, passerelle d'accès, relais sécurisé, chaînes TV ; **non obligatoires pour une source de connexion IPTV** — références de licence par chaîne et par source (conservées, restrictions facultatives).
