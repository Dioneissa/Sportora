# Accès libre et abonnement Premium

## Règle
Aucun compte n'est nécessaire pour consulter sports, championnats, scores, classements, statistiques, calendriers, équipes. Aucun écran de connexion au démarrage. Le compte n'est demandé qu'au moment de s'abonner (ou pour les favoris et l'espace personnel).

## Parcours
1. Le visiteur ouvre un match et appuie sur **Regarder**.
2. `GET /v1/matches/:id/streams` (public) renvoie les flux gratuits lisibles, et pour les flux Premium **seulement leur existence** (`locked`, sans URL).
3. Visiteur → présentation Premium : avantages, tarifs (`GET /v1/plans`), **Devenir Premium**, **Créer un compte**, **Se connecter**.
4. Choix de l'offre → création/connexion du compte → paiement (`POST /me/checkout`, montant lu en base).
5. Le backend confirme le paiement et active l'abonnement ; l'app relit `GET /me/payments/:id` avant de revenir automatiquement au match.
6. Relecture des flux : l'URL Premium est renvoyée si l'abonnement est valide, le territoire autorisé et l'appareil enregistré.

## Sécurité (appliquée côté serveur)
- Décision Premium = base de données (abonnement actif et non expiré). Aucune variable ou bouton local ne protège un flux.
- URL Premium jamais envoyée à un visiteur ou à un compte gratuit ; vérifié par `test/e2e-premium.mjs`.
- Territoire et licence toujours vérifiés : un abonnement ne contourne pas une restriction territoriale.
- Montant du paiement figé en base ; activation idempotente (rejouer une confirmation ne prolonge pas deux fois).
- Limite d'appareils par offre (`plans.max_devices`), identifiant d'appareil anonyme (`X-Device-Id`).
- Expiration : contrôlée à chaque lecture, plus un nettoyage horaire.
- **Limite connue** : une fois l'URL d'un flux tiers remise à un abonné, celui-ci pourrait la partager. Une protection de niveau URL exige un CDN avec URL signées/jetons courts ou le DRM du fournisseur ; non fait ici.

## Paiement
`PAYMENTS_MODE` : `simulated` (défaut en développement) = **paiement de test**, aucun argent, issue enregistrée par le backend ; `off` (défaut en production) = paiement indisponible, l'app l'indique. **Wave, Orange Money et cartes ne sont pas branchés** : il faut vos identifiants marchands ; l'activation se fera alors uniquement sur confirmation signée du fournisseur (webhook) via la même fonction `activateFromPayment`.

## Administration
- `/premium` : abonnés (statut, dates, résiliation), statistiques de conversion gratuit → Premium, revenus confirmés, expirations à 7 jours.
- Offres et tarifs (prix, durée, appareils max, avantages, activation), paiements et appareils en lecture.
- **Les prix sont à définir par vous** : tant qu'aucune offre n'est active et tarifée, l'app affiche « tarifs prochainement ».

## Tests
`src/premium/entitlement.spec.ts`, `src/streaming/rights.spec.ts`, `test/e2e-premium.mjs` (41 vérifications sur API + base réelles : visiteur, compte gratuit, paiement refusé puis confirmé, lecture, appareils, renouvellement, annulation/reprise, expiration, hors territoire, droits admin), `apps/mobile/test/premium_test.dart`.
