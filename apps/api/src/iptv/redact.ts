/** Expurgation systématique avant tout journal / message d'erreur / historique : aucun identifiant, mot de passe ou URL secrète. */
const URL_CREDS = /(https?:\/\/)([^\s/@:]+):([^\s/@]+)@/gi;
const PATH_CREDS = /(\/(?:live|movie|series|play|get)\/)([^/\s?]+)\/([^/\s?]+)\//gi;           // /live/user/pass/123.m3u8
const SPORTORA_PLAYBACK = /(\/v\d+\/iptv\/play\/)[^/\s?#]+(?=\/index\.(?:m3u8|mpd)(?:[?#\s]|$))/gi;
const QUERY_SECRETS = /([?&](?:username|user|password|pass|pwd|token|access[_-]?token|auth[_-]?token|id[_-]?token|refresh[_-]?token|jwt|key|api[_-]?key|secret|auth|signature|sig|credential|session(?:_id)?|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|googleaccessid|policy|key-pair-id)=)[^&\s#]+/gi;
const BEARER = /(bearer\s+)[a-z0-9._~+/=-]+/gi;

export function redact(text: string, extra: string[] = []): string {
  let out = String(text)
    .replace(URL_CREDS, '$1[REDACTED]@')
    .replace(SPORTORA_PLAYBACK, '$1[REDACTED]')
    .replace(PATH_CREDS, '$1[REDACTED]/[REDACTED]/')
    .replace(QUERY_SECRETS, '$1[REDACTED]')
    .replace(BEARER, '$1[REDACTED]');
  for (const s of extra) if (s && s.length >= 4) out = out.split(s).join('[REDACTED]');
  return out;
}
