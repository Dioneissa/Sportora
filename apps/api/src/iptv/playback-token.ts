import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Jeton de lecture à courte durée, signé (HMAC-SHA256). Le lecteur Flutter ne reçoit qu'une URL Sportora contenant ce jeton :
 * l'URL réelle du panel (et ses identifiants) ne sort jamais du serveur. Le jeton lie utilisateur + chaîne + session et expire vite.
 */
export interface PlaybackClaims { sub: string; ch: string; sid: string; exp: number /* secondes epoch */; src?: string /* source de la chaîne */; cc?: string | null /* pays au moment de l'émission, pour revérifier les droits */
  /** Connexion IPTV d'un appareil (Xtream/M3U) : `cn` = connexion, `it` = contenu (`live:123`, `movie:45:mp4`…), `dr` = segments directs autorisés. */
  cn?: string; it?: string; dr?: boolean }

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signPlayback(claims: PlaybackClaims, secret: string): string {
  const body = b64(JSON.stringify(claims));
  return `${body}.${b64(createHmac('sha256', secret).update(body).digest())}`;
}

export type PlaybackVerdict = { ok: true; claims: PlaybackClaims } | { ok: false; reason: 'malformed' | 'signature' | 'expired' };

export function verifyPlayback(token: string, secret: string, nowMs = Date.now()): PlaybackVerdict {
  const [body, sig] = token.split('.');
  if (!body || !sig) return { ok: false, reason: 'malformed' };
  const expected = createHmac('sha256', secret).update(body).digest();
  const given = Buffer.from(sig, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'signature' };
  let claims: PlaybackClaims;
  try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return { ok: false, reason: 'malformed' }; }
  if (typeof claims.sub !== 'string' || typeof claims.ch !== 'string' || typeof claims.sid !== 'string' || typeof claims.exp !== 'number') return { ok: false, reason: 'malformed' };
  if (nowMs / 1000 >= claims.exp) return { ok: false, reason: 'expired' };
  return { ok: true, claims };
}

/** Où va le lecteur ? Une URL « credentialed » est relayée par le backend ; une URL « tokenized » peut être redirigée. */
export function playbackStrategy(exposure: 'tokenized' | 'credentialed'): 'redirect' | 'proxy' {
  return exposure === 'tokenized' ? 'redirect' : 'proxy';
}
