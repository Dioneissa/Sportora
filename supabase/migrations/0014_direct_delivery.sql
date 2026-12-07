-- Mode de livraison « direct » : l'API renvoie l'URL de la ligne à l'application, qui lit chez le fournisseur (comme un lecteur IPTV classique).
-- Réglage par connexion ; « auto » (segments directs si sûr) reste la valeur par défaut, « relay » = tout par le serveur.
alter table iptv_connections drop constraint if exists iptv_connections_delivery_check;
alter table iptv_connections add constraint iptv_connections_delivery_check check (delivery in ('auto', 'relay', 'direct'));
alter table external_playlists drop constraint if exists external_playlists_delivery_check;
alter table external_playlists add constraint external_playlists_delivery_check check (delivery in ('auto', 'relay', 'direct'));
