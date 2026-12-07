-- Le code d'activation d'un appareil n'expire plus : il ne change que lorsqu'une activation le consomme.
update device_registry set code_expires_at = null where code_expires_at is not null;
