/**
 * Diagnostic des échecs de lecture : classe une erreur réseau ou un code HTTP du fournisseur dans une liste fermée.
 * Pure : aucune requête, aucun identifiant. Le code est ce qui voyage (journal admin, relais → application) ; le texte
 * d'affichage est décidé côté application. On constate, on ne contourne rien : un refus reste un refus.
 */
export type DiagCode =
  | 'url_invalide' | 'adresse_refusee' | 'dns' | 'connexion_refusee' | 'timeout' | 'tls' | 'trop_de_redirections'
  | 'http_401' | 'http_403' | 'http_404' | 'http_416' | 'http_429' | 'http_456' | 'http_5xx' | 'http_autre' | 'reseau';

export const DIAG_CODES: readonly DiagCode[] = ['url_invalide', 'adresse_refusee', 'dns', 'connexion_refusee', 'timeout', 'tls', 'trop_de_redirections',
  'http_401', 'http_403', 'http_404', 'http_416', 'http_429', 'http_456', 'http_5xx', 'http_autre', 'reseau'];

export function diagnoseStatus(status: number): DiagCode {
  if (status === 401 || status === 403 || status === 404 || status === 416 || status === 429 || status === 456) return `http_${status}` as DiagCode;
  if (status >= 500 && status <= 599) return 'http_5xx';
  return 'http_autre';
}

const TLS_CODES = /^(CERT_|DEPTH_ZERO_|SELF_SIGNED|UNABLE_TO_(VERIFY|GET_ISSUER)|ERR_TLS_|ERR_SSL_|UNKNOWN_CA|EPROTO)/i;

/** Remonte la chaîne `cause` (fetch Node enveloppe l'erreur réelle) et en tire un code. Messages d'erreur jamais conservés : ils peuvent contenir une URL. */
export function diagnoseError(e: unknown): DiagCode {
  const seen = new Set<unknown>();
  let cur: unknown = e;
  const msgs: string[] = [];
  for (let i = 0; i < 5 && cur && typeof cur === 'object' && !seen.has(cur); i++) {
    seen.add(cur);
    const o = cur as { code?: unknown; name?: unknown; message?: unknown; cause?: unknown };
    const code = typeof o.code === 'string' ? o.code : '';
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NODATA' || code === 'EAI_FAIL') return 'dns';
    if (code === 'ECONNREFUSED') return 'connexion_refusee';
    if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT') return 'timeout';
    if (TLS_CODES.test(code)) return 'tls';
    if (o.name === 'AbortError' || o.name === 'TimeoutError') return 'timeout';
    if (typeof o.message === 'string') msgs.push(o.message);
    cur = o.cause;
  }
  const m = msgs.join(' | ');
  if (/trop de redirections/i.test(m)) return 'trop_de_redirections';
  if (/adresse amont interne|protocole amont refusé|identifiants refusée/i.test(m)) return 'adresse_refusee';
  if (/URL amont invalide|Invalid URL/i.test(m)) return 'url_invalide';
  return 'reseau';
}

/** Texte pour l'administrateur (journal) : contient le code et rien d'autre. */
export const DIAG_LABELS: Record<DiagCode, string> = {
  url_invalide: 'adresse du fournisseur invalide', adresse_refusee: 'adresse refusée par la garde SSRF', dns: 'nom de domaine introuvable (DNS)',
  connexion_refusee: 'connexion refusée par le serveur', timeout: 'délai dépassé', tls: 'erreur de certificat ou TLS', trop_de_redirections: 'trop de redirections',
  http_401: 'HTTP 401 : identifiants refusés', http_403: 'HTTP 403 : accès interdit', http_404: 'HTTP 404 : flux introuvable', http_416: 'HTTP 416 : plage demandée invalide',
  http_429: 'HTTP 429 : trop de requêtes', http_456: 'HTTP 456 : refus propre au fournisseur', http_5xx: 'erreur du serveur du fournisseur (5xx)', http_autre: 'réponse HTTP inattendue', reseau: 'erreur réseau',
};
