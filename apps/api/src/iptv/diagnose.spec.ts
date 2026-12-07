import { describe, expect, it } from 'vitest';
import { DIAG_CODES, DIAG_LABELS, diagnoseError, diagnoseStatus } from './diagnose.js';

const wrapped = (code: string, name = 'Error') => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x http://u:p@h/'), { code, name }) });

describe('diagnostic des échecs de lecture', () => {
  it('classe les codes HTTP du fournisseur', () => {
    expect(diagnoseStatus(401)).toBe('http_401');
    expect(diagnoseStatus(403)).toBe('http_403');
    expect(diagnoseStatus(404)).toBe('http_404');
    expect(diagnoseStatus(416)).toBe('http_416');
    expect(diagnoseStatus(429)).toBe('http_429');
    expect(diagnoseStatus(456)).toBe('http_456');
    expect(diagnoseStatus(503)).toBe('http_5xx');
    expect(diagnoseStatus(418)).toBe('http_autre');
  });
  it('classe les erreurs réseau, y compris derrière l\'enveloppe « fetch failed »', () => {
    expect(diagnoseError(wrapped('ENOTFOUND'))).toBe('dns');
    expect(diagnoseError(wrapped('EAI_AGAIN'))).toBe('dns');
    expect(diagnoseError(wrapped('ECONNREFUSED'))).toBe('connexion_refusee');
    expect(diagnoseError(wrapped('UND_ERR_CONNECT_TIMEOUT'))).toBe('timeout');
    expect(diagnoseError(wrapped('ETIMEDOUT'))).toBe('timeout');
    expect(diagnoseError(wrapped('CERT_HAS_EXPIRED'))).toBe('tls');
    expect(diagnoseError(wrapped('DEPTH_ZERO_SELF_SIGNED_CERT'))).toBe('tls');
    expect(diagnoseError(wrapped('ERR_TLS_CERT_ALTNAME_INVALID'))).toBe('tls');
    expect(diagnoseError(wrapped('', 'AbortError'))).toBe('timeout');
    expect(diagnoseError(Object.assign(new Error('lookup'), { code: 'ENOTFOUND' }))).toBe('dns'); // erreur levée par le contrôle SSRF (lookup)
  });
  it('reconnaît les refus internes (SSRF, URL, redirections) et retombe sur « réseau » sinon', () => {
    expect(diagnoseError(new Error('adresse amont interne refusée'))).toBe('adresse_refusee');
    expect(diagnoseError(new Error('URL amont invalide'))).toBe('url_invalide');
    expect(diagnoseError(new Error('trop de redirections amont'))).toBe('trop_de_redirections');
    expect(diagnoseError(new Error('boom'))).toBe('reseau');
    expect(diagnoseError(undefined)).toBe('reseau');
    expect(diagnoseError('texte')).toBe('reseau');
  });
  it('ne laisse jamais le message d\'origine (adresse, identifiants) dans le diagnostic', () => {
    const e = wrapped('ECONNRESET');
    const out = `${diagnoseError(e)} ${DIAG_LABELS[diagnoseError(e)]}`;
    expect(out).not.toMatch(/http|@|u:p/i);
  });
  it('chaque code a un libellé administrateur', () => {
    for (const c of DIAG_CODES) expect(DIAG_LABELS[c]).toBeTruthy();
  });
});
