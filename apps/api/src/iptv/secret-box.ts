import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/**
 * Chiffrement AES-256-GCM des secrets stockés (identifiants de panel, identifiants d'abonnés).
 * La clé (32 octets, base64) vient de IPTV_SECRET_KEY, jamais de la base. Format : v1.<iv>.<tag>.<données> (base64url).
 * Les données authentifiées (`aad`) lient le secret à son contexte (ex. id du compte) : un chiffré copié ailleurs est refusé.
 */
export class SecretBox {
  private readonly key: Buffer;
  constructor(keyBase64: string) {
    this.key = Buffer.from(keyBase64, 'base64');
    if (this.key.length !== 32) throw new Error('IPTV_SECRET_KEY doit être une clé de 32 octets encodée en base64');
  }
  static generateKey() { return randomBytes(32).toString('base64'); }

  encrypt(plain: string, aad = ''): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(aad));
    const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }

  decrypt(token: string, aad = ''): string {
    const [v, iv, tag, data] = token.split('.');
    if (v !== 'v1' || !iv || !tag || !data) throw new Error('secret chiffré invalide');
    const d = createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    try { return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8'); }
    catch { throw new Error('secret illisible (clé ou contexte incorrect)'); }
  }
}
