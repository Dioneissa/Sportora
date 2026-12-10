import { Controller, Get, Headers, Logger, NotFoundException, Param, Query, Res } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Readable } from 'node:stream';
import { DIAG_LABELS, diagnoseError, diagnoseStatus } from './diagnose.js';
import { redact } from './redact.js';
import { Public } from '../auth/roles.js';
import { IptvRelayService } from './iptv-relay.service.js';
import { canGoDirect, isGenericContentType, looksLikePlaylist, mediaContentType, readBounded, rewritePlaylist, startsLikePlaylist } from './relay.js';
import type { SourceProfile } from './source-profile.js';
import type { PlaybackClaims } from './playback-token.js';

interface RelayCtx { direct: boolean; secrets: string[]; profile: SourceProfile | null; key?: string; sourceOrigin: string }
const PLAYLIST_TYPE = 'application/vnd.apple.mpegurl';
const MAX_PLAYLIST_BYTES = 2_000_000;
const INVALID_XML_ENTITY = /&(?!#(?:x[\da-f]+|\d+);|(?:amp|lt|gt|apos|quot);)/i;

function decodeXmlEntities(value: string): string | null {
  if (INVALID_XML_ENTITY.test(value)) return null;
  let invalid = false;
  const decoded = value.replace(/&#(x[\da-f]+|\d+);/gi, (_entity, code: string) => {
    try {
      const point = code[0]!.toLowerCase() === 'x' ? Number.parseInt(code.slice(1), 16) : Number.parseInt(code, 10);
      if (point < 0 || point > 0x10ffff) { invalid = true; return ''; }
      return String.fromCodePoint(point);
    } catch { invalid = true; return ''; }
  }).replace(/&(amp|lt|gt|apos|quot);/gi, (_entity, name: string) => ({ amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' })[name.toLowerCase()]!);
  return invalid ? null : decoded;
}

/** Décodage XML selon le BOM ou la déclaration (puis normalisation UTF-8 pour la réponse HTTP). */
function decodeDashXml(bytes: Uint8Array): string {
  let encoding = 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
  else if (bytes[0] === 0x3c && bytes[1] === 0x00) encoding = 'utf-16le';
  else if (bytes[0] === 0x00 && bytes[1] === 0x3c) encoding = 'utf-16be';
  else {
    const prefix = String.fromCharCode(...bytes.subarray(0, Math.min(bytes.length, 256)));
    const declaration = /<\?xml\b[^?]*\bencoding\s*=\s*(['"])([^'"]+)\1/i.exec(prefix);
    if (declaration?.[2]) encoding = declaration[2];
  }
  let text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (!/^utf-?8$/i.test(encoding)) text = text.replace(/(<\?xml\b[^?]*\bencoding\s*=\s*)(['"])[^'"]+\2/i, '$1"UTF-8"');
  return text;
}

/** Vérification structurelle minimale sans résolution d'entités XML ni accès réseau. */
function isWellFormedMpd(text: string): boolean {
  const stack: string[] = [];
  let roots = 0;
  let rootName = '';
  for (let i = 0; i < text.length;) {
    if (text[i] !== '<') {
      const next = text.indexOf('<', i);
      const end = next < 0 ? text.length : next;
      const body = text.slice(i, end);
      if ((stack.length === 0 && body.trim()) || INVALID_XML_ENTITY.test(body)) return false;
      i = end;
      continue;
    }
    if (text.startsWith('<!--', i)) { const end = text.indexOf('-->', i + 4); if (end < 0 || text.slice(i + 4, end).includes('--')) return false; i = end + 3; continue; }
    if (text.startsWith('<![CDATA[', i)) { const end = text.indexOf(']]>', i + 9); if (end < 0 || stack.length === 0) return false; i = end + 3; continue; }
    if (text.startsWith('<?', i)) { const end = text.indexOf('?>', i + 2); if (end < 0) return false; i = end + 2; continue; }
    if (/^<!DOCTYPE\b/i.test(text.slice(i, i + 10)) || text.startsWith('<!', i)) return false;
    let end = i + 1; let quote = '';
    for (; end < text.length; end++) {
      const c = text[end]!;
      if (quote) { if (c === quote) quote = ''; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
    }
    if (end >= text.length || quote) return false;
    const tag = text.slice(i, end + 1);
    const close = /^<\/([A-Za-z_][\w:.-]*)\s*>$/.exec(tag);
    if (close) { if (stack.pop() !== close[1]) return false; }
    else {
      const open = /^<([A-Za-z_][\w:.-]*)([\s\S]*)>$/.exec(tag);
      if (!open) return false;
      let attrs = open[2]!.trim(); const selfClosing = attrs.endsWith('/');
      if (selfClosing) attrs = attrs.slice(0, -1).trimEnd();
      const names = new Set<string>();
      while (attrs) {
        const attr = /^([A-Za-z_][\w:.-]*)\s*=\s*(["'])/.exec(attrs);
        if (!attr || names.has(attr[1]!)) return false;
        names.add(attr[1]!);
        const quoteAt = attr[0].length - 1; const valueEnd = attrs.indexOf(attr[2]!, quoteAt + 1);
        const value = attrs.slice(quoteAt + 1, valueEnd);
        if (valueEnd < 0 || value.includes('<') || INVALID_XML_ENTITY.test(value)) return false;
        const rest = attrs.slice(valueEnd + 1);
        if (rest && !/^\s/.test(rest)) return false;
        attrs = rest.trimStart();
      }
      if (stack.length === 0) { roots++; rootName = open[1]!; }
      if (!selfClosing) stack.push(open[1]!);
    }
    i = end + 1;
  }
  return roots === 1 && stack.length === 0 && rootName.split(':').at(-1) === 'MPD';
}

/** Détecte aussi les BaseURL absolues encodées en entités ou en CDATA. */
function hasAbsoluteBaseUrl(text: string): boolean {
  const tags = /<((?:[\w.-]+:)?BaseURL)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;
  for (const match of text.matchAll(tags)) {
    let value = match[2]!.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    if (value.includes('<')) return true;
    const decoded = decodeXmlEntities(value);
    if (decoded === null || /^\s*(?:https?:)?\/\//i.test(decoded)) return true;
  }
  return false;
}

/** Les URI média absolues sortiraient du relais comme les BaseURL absolues : les refuser plutôt que divulguer l'URL amont. */
function hasAbsoluteDashResource(text: string): boolean {
  const xml = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  const attrs = /\b(?:media|initialization|index|bitstreamSwitching|sourceURL)\s*=\s*(['"])(.*?)\1/gi;
  for (const match of xml.matchAll(attrs)) {
    const decoded = decodeXmlEntities(match[2]!);
    if (decoded === null || /^\s*(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(decoded)) return true;
  }
  return false;
}

/** Les URI statiques avec secrets sont relayées sous forme de blobs chiffrés; les templates secrets non résolubles sont refusés. */
function protectSensitiveDashResources(text: string, manifestUrl: string, token: string, sid: string, encrypt: (url: string, sid: string) => string): string | null {
  const baseTags = [...text.matchAll(/<((?:[\w.-]+:)?BaseURL)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)];
  const bases = baseTags.map((m) => decodeXmlEntities(m[2]!.replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim()));
  if (bases.some((b) => b === null)) return null;
  const sensitiveBaseIndex = bases.findIndex((b) => {
    if (b === null || redact(b) !== b) return true;
    try { const u = new URL(b, manifestUrl); return !!u.search || !!u.hash; } catch { return true; }
  });
  if (sensitiveBaseIndex >= 0 && bases.length !== 1) return null;
  const attribute = /(\b(?:media|initialization|index|bitstreamSwitching|sourceURL)\s*=\s*)(['"])(.*?)\2/gi;
  let failed = false;
  const root = bases.length === 1 ? new URL(bases[0]!, manifestUrl).href : new URL('.', manifestUrl).href;
  let rewritten = text.replace(attribute, (whole, prefix: string, quote: string, raw: string) => {
    const value = decodeXmlEntities(raw);
    if (value === null) return whole;
    let original: URL;
    try { original = new URL(value, root); } catch { failed = true; return whole; }
    if (redact(value) === value && !original.search && !original.hash) return whole;
    if (bases.length > 1) { failed = true; return whole; }
    if (value.includes('$')) {
      const variables: string[] = [];
      const template = value.replace(/\$(Number|Time|RepresentationID|Bandwidth)(%0\d+d)?\$/g, (_match, name: string, format: string | undefined) => {
        const index = variables.length;
        variables.push(`v${index}=$${name}${format ?? ''}$`);
        return `__SPORTORA_DASH_VAR_${index}_${name}__`;
      });
      if (variables.length === 0 || /\$(?!\$)[A-Za-z][^$]*\$/.test(template)) { failed = true; return whole; }
      let target: URL;
      try { target = new URL(template, root); } catch { failed = true; return whole; }
      for (const [name, item] of new URL(root).searchParams) if (!target.searchParams.has(name)) target.searchParams.append(name, item);
      for (const [name, item] of new URL(manifestUrl).searchParams) if (!target.searchParams.has(name)) target.searchParams.append(name, item);
      const blob = encrypt(target.href, sid);
      const route = `/v1/iptv/dashtemplate/${token}/${blob}?${variables.join('&')}`.replace(/&/g, '&amp;');
      return `${prefix}${quote}${route}${quote}`;
    }
    let target: URL;
    try { target = new URL(value, root); } catch { failed = true; return whole; }
    for (const [name, item] of new URL(root).searchParams) if (!target.searchParams.has(name)) target.searchParams.append(name, item);
    for (const [name, item] of new URL(manifestUrl).searchParams) if (!target.searchParams.has(name)) target.searchParams.append(name, item);
    const blob = encrypt(target.href, sid);
    return `${prefix}${quote}/v1/iptv/dashasset/${token}/${blob}${quote}`;
  });
  if (failed) return null;
  if (sensitiveBaseIndex >= 0) {
    let index = 0;
    rewritten = rewritten.replace(/(<((?:[\w.-]+:)?BaseURL)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (_whole, open: string, _name: string, _value: string, close: string) => {
      const current = index++;
      if (current !== sensitiveBaseIndex) return _whole;
      const blob = encrypt(root, sid);
      return `${open}/v1/iptv/dashbase/${token}/${blob}/${close}`;
    });
  }
  return rewritten;
}

function mergeDashQueries(target: URL, inheritedUrls: string[], query: Record<string, unknown>) {
  for (const inheritedUrl of inheritedUrls) {
    for (const [name, value] of new URL(inheritedUrl).searchParams) if (!target.searchParams.has(name)) target.searchParams.append(name, value);
  }
  // Les paramètres d'authentification du fournisseur prévalent sur les ajouts venant du lecteur.
  for (const [name, raw] of Object.entries(query)) {
    if (target.searchParams.has(name)) continue;
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) if (typeof value === 'string') target.searchParams.append(name, value);
  }
}

/**
 * Relais de lecture. Le jeton (HMAC, durée limitée) est la seule authentification : le lecteur ne présente pas d'en-tête
 * d'autorisation. Réponses volontairement uniformes (404) pour ne rien révéler sur les chaînes ou le panel.
 */
@Controller('iptv')
export class IptvController {
  private readonly log = new Logger('IptvRelay');
  constructor(private readonly relay: IptvRelayService) {}

  /** Diagnostic sans secret : étape, hôte du fournisseur, code reçu. Jamais d'identifiants ni de chemin complet. */
  private trace(stage: string, url: string, status: number | string) {
    let host = '?'; try { host = new URL(url).host; } catch { /* adresse illisible */ }
    this.log.warn(redact(`${stage} fournisseur=${host} statut=${status}`));
  }

  private deny(res: Response): never { res.setHeader('Cache-Control', 'no-store'); throw new NotFoundException(); }

  /** Point d'entrée : playlist de la chaîne. Revérifie les droits avant chaque envoi. */
  @Public() @SkipThrottle() @Get('play/:token/index.m3u8')
  async play(@Param('token') token: string, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const claims = v.claims;
    const start = await this.relay.resolve(claims); // revérifie droits, chaîne et source avant tout envoi
    if (!start) this.deny(res);
    return this.serve(res, token, claims.sid, start, undefined, await this.ctx(claims));
  }

  /**
   * DASH : manifeste puis segments relatifs au manifeste (…/play/<jeton>/<chemin>). Un manifeste à BaseURL absolue n'est pas relayé
   * (il ferait contourner le relais) : refusé plutôt que laissé fuir.
   */
  @Public() @SkipThrottle() @Get('play/:token/index.mpd')
  async playDash(@Param('token') token: string, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    res.setHeader('Cache-Control', 'no-store');
    const ctx = await this.ctx(v.claims);
    if (v.claims.cn && !ctx) this.deny(res); // activation/connexion révoquée depuis l'émission du jeton
    let up: Awaited<ReturnType<IptvRelayService['fetchUpstream']>>;
    try { up = await this.relay.fetchUpstream(start, undefined, ctx ? { profile: ctx.profile, key: ctx.key, sourceOrigin: ctx.sourceOrigin } : undefined); }
    catch (e) {
      const d = diagnoseError(e);
      this.trace(`manifeste DASH amont injoignable [${d}] ${DIAG_LABELS[d]}`, start, d);
      // Ces codes décrivent un rejet de la garde ou du relais avant réponse fournisseur.
      const internal = d === 'url_invalide' || d === 'adresse_refusee' || d === 'trop_de_redirections';
      res.status(502).setHeader('Content-Type', 'text/plain').send(`${internal ? 'relay_error' : 'provider_error'}:${d}`); return;
    }
    if (!up.res.ok) {
      const d = diagnoseStatus(up.res.status);
      this.trace(`manifeste DASH refusé [${d}] ${DIAG_LABELS[d]}`, up.finalUrl, up.res.status);
      await up.res.body?.cancel();
      res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_refused:${up.res.status}`); return;
    }
    const declared = Number(up.res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > MAX_PLAYLIST_BYTES) {
      await up.res.body?.cancel().catch(() => undefined);
      res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:manifest_too_large'); return;
    }
    let bytes: Uint8Array;
    {
      let gone = false;
      const reader = up.res.body?.getReader();
      const onClose = () => { if (res.writableEnded) return; gone = true; void reader?.cancel().catch(() => undefined); };
      res.on('close', onClose);
      try {
        if (!reader) { res.off?.('close', onClose); bytes = new Uint8Array(0); }
        else {
          const read = await readBounded(reader, MAX_PLAYLIST_BYTES, [], () => gone);
          res.off?.('close', onClose);
          if (!read.ok) {
            if (read.reason === 'cancelled') { this.trace('lecture du manifeste DASH interrompue : client parti', up.finalUrl, 'client_closed'); return; }
            res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:manifest_too_large'); return;
          }
          bytes = new Uint8Array(read.buf.buffer, read.buf.byteOffset, read.buf.byteLength);
        }
      } catch (e) {
        res.off?.('close', onClose);
        if (gone) return;
        const d = diagnoseError(e);
        this.trace(`lecture du manifeste DASH interrompue [${d}] ${DIAG_LABELS[d]}`, up.finalUrl, d);
        res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_error:${d}`); return;
      }
    }
    let text: string;
    try { text = decodeDashXml(bytes); }
    catch { res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:invalid_manifest_encoding'); return; }
    if (!isWellFormedMpd(text)) { res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:invalid_manifest'); return; }
    if (hasAbsoluteBaseUrl(text)) {
      this.trace('manifeste DASH refusé [BaseURL absolue]', up.finalUrl, 'relay_policy');
      res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:absolute_base_url'); return;
    }
    if (hasAbsoluteDashResource(text)) {
      this.trace('manifeste DASH refusé [URI de ressource absolue]', up.finalUrl, 'relay_policy');
      res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:absolute_resource_url'); return;
    }
    const protectedText = protectSensitiveDashResources(text, up.finalUrl, token, v.claims.sid, (url, sid) => this.relay.encryptUpstream(url, sid));
    if (protectedText === null) {
      this.trace('manifeste DASH refusé [URI sensible non relayable en sécurité]', up.finalUrl, 'relay_policy');
      res.status(502).setHeader('Content-Type', 'text/plain').send('relay_error:sensitive_resource_url'); return;
    }
    // Le MPD peut rediriger vers un chemin et ajouter un jeton temporaire en query.
    // Conserver cette URL côté serveur, sans la renvoyer dans la réponse au lecteur.
    this.relay.rememberDashManifest(v.claims.sid, up.finalUrl);
    res.status(200).setHeader('Content-Type', 'application/dash+xml').send(protectedText);
  }

  @Public() @SkipThrottle() @Get('play/:token/*path')
  async dashFile(@Param('token') token: string, @Param('path') path: string | string[], @Headers('range') range: string | undefined, @Res() res: Response, @Query() query: Record<string, unknown> = {}) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    const parts = Array.isArray(path) ? path : [path];
    if (parts.some((p) => p === '' || p === '.' || p === '..' || /%2e|%2f|%5c|[\\/]/i.test(p))) this.deny(res);
    const manifestUrl = this.relay.dashManifestUrl(v.claims.sid);
    if (!manifestUrl) this.deny(res);
    const base = new URL('.', manifestUrl);
    const target = new URL(parts.map(encodeURIComponent).join('/'), base);
    if (target.origin !== base.origin || !target.href.startsWith(base.href)) this.deny(res);
    // Les paramètres du MPD final sont parfois des jetons requis pour chaque ressource.
    mergeDashQueries(target, [manifestUrl], query);
    return this.serve(res, token, v.claims.sid, target.href, range, await this.ctx(v.claims));
  }

  /** BaseURL signée réécrite en référence chiffrée : les paramètres fournisseur restent côté serveur. */
  @Public() @SkipThrottle() @Get('dashbase/:token/:blob/*path')
  async dashBase(@Param('token') token: string, @Param('blob') blob: string, @Param('path') path: string | string[], @Headers('range') range: string | undefined, @Res() res: Response, @Query() query: Record<string, unknown> = {}) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    let baseUrl: string;
    try { baseUrl = this.relay.decryptUpstream(blob, v.claims.sid); } catch { this.deny(res); }
    const parts = Array.isArray(path) ? path : [path];
    if (parts.some((p) => p === '' || p === '.' || p === '..' || /%2e|%2f|%5c|[\\/]/i.test(p))) this.deny(res);
    let target: URL;
    try { target = new URL(parts.map(encodeURIComponent).join('/'), baseUrl); } catch { this.deny(res); }
    mergeDashQueries(target, [baseUrl, this.relay.dashManifestUrl(v.claims.sid) ?? baseUrl], query);
    return this.serve(res, token, v.claims.sid, target.href, range, await this.ctx(v.claims));
  }

  /** URI template signée chiffrée : seules ses variables DASH substituées voyagent dans la requête Sportora. */
  @Public() @SkipThrottle() @Get('dashtemplate/:token/:blob')
  async dashTemplate(@Param('token') token: string, @Param('blob') blob: string, @Headers('range') range: string | undefined, @Res() res: Response, @Query() query: Record<string, unknown> = {}) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    if (!await this.relay.resolve(v.claims)) this.deny(res);
    let template: string;
    try { template = this.relay.decryptUpstream(blob, v.claims.sid); } catch { this.deny(res); }
    let missing = false;
    const target = template.replace(/__SPORTORA_DASH_VAR_(\d+)_(Number|Time|RepresentationID|Bandwidth)__/g, (_marker, index: string, name: string) => {
      const value = query[`v${index}`];
      if (typeof value !== 'string' || value.length > 200) { missing = true; return ''; }
      if (name === 'RepresentationID') {
        if (!/^[A-Za-z0-9_.-]{1,128}$/.test(value) || value === '.' || value === '..') { missing = true; return ''; }
      } else if (!/^\d{1,20}$/.test(value)) { missing = true; return ''; }
      return value;
    });
    if (missing || /__SPORTORA_DASH_VAR_\d+_(?:Number|Time|RepresentationID|Bandwidth)__/.test(target)) this.deny(res);
    return this.serve(res, token, v.claims.sid, target, range, await this.ctx(v.claims));
  }

  /** URI statique chiffrée du MPD : revérifie les droits avant de lire la ressource amont. */
  @Public() @SkipThrottle() @Get('dashasset/:token/:blob')
  async dashAsset(@Param('token') token: string, @Param('blob') blob: string, @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    if (!await this.relay.resolve(v.claims)) this.deny(res);
    let target: string;
    try { target = this.relay.decryptUpstream(blob, v.claims.sid); } catch { this.deny(res); }
    return this.serve(res, token, v.claims.sid, target, range, await this.ctx(v.claims));
  }

  /** Playlists secondaires et segments : l'adresse amont est chiffrée dans l'URL et liée à la session. */
  @Public() @SkipThrottle() @Get('seg/:token/:blob')
  async seg(@Param('token') token: string, @Param('blob') blob: string, @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok) this.deny(res);
    let upstream: string;
    try { upstream = this.relay.decryptUpstream(blob, v.claims.sid); } catch { this.deny(res); }
    const ctx = await this.ctx(v.claims);
    if (v.claims.cn && !ctx) this.deny(res); // connexion d'appareil : accès retiré depuis l'émission du jeton
    return this.serve(res, token, v.claims.sid, upstream, range, ctx);
  }

  /** Film ou direct continu d'une connexion d'appareil : flux relayé tel quel (lecture par morceaux prise en charge), accès revérifié à chaque requête. */
  @Public() @SkipThrottle() @Get('m/:token/:name')
  async media(@Param('token') token: string, @Headers('range') range: string | undefined, @Res() res: Response) {
    if (!this.relay.enabled) this.deny(res);
    const v = this.relay.verify(token);
    if (!v.ok || !v.claims.cn) this.deny(res);
    const start = await this.relay.resolve(v.claims);
    if (!start) this.deny(res);
    return this.serve(res, token, v.claims.sid, start, range, await this.ctx(v.claims));
  }

  /** Contexte d'une connexion d'appareil (identifiants à ne jamais laisser sortir, segments directs permis). */
  private async ctx(claims: PlaybackClaims): Promise<RelayCtx | undefined> {
    if (!claims.cn) return undefined;
    const c = await this.relay.contextFor(claims);
    if (!c) return undefined;
    let sourceOrigin: string;
    try { sourceOrigin = new URL(c.url).origin; } catch { return undefined; }
    return { direct: c.direct, secrets: c.secrets, profile: c.profile ?? null, key: c.key, sourceOrigin };
  }

  private async serve(res: Response, token: string, sid: string, url: string, range?: string, ctx?: RelayCtx) {
    res.setHeader('Cache-Control', 'no-store');
    let up: Awaited<ReturnType<IptvRelayService['fetchUpstream']>>;
    const t0 = Date.now();
    try { up = await this.relay.fetchUpstream(url, range, ctx ? { profile: ctx.profile, key: ctx.key, sourceOrigin: ctx.sourceOrigin } : undefined); const dt = Date.now() - t0; if (dt > 1500) this.trace(`amont lent (${dt} ms)`, up.finalUrl, up.res.status); } catch (e) {
      const d = diagnoseError(e); // code fermé seulement : le message d'origine peut contenir l'adresse du fournisseur
      this.trace(`amont injoignable [${d}] ${DIAG_LABELS[d]}`, url, d);
      res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_error:${d}`); return;
    }
    if (!up.res.ok && up.res.status !== 206) { this.trace(`${up.finalUrl === url ? 'amont refuse (1re demande)' : 'amont refuse (après redirection)'} [${diagnoseStatus(up.res.status)}] ${DIAG_LABELS[diagnoseStatus(up.res.status)]}`, up.finalUrl, up.res.status); await up.res.body?.cancel(); if (up.res.status === 404) { res.status(404).end(); return; } res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_refused:${up.res.status}`); return; }

    const ctype = up.res.headers.get('content-type');
    const asText = /mpegurl|text\//i.test(ctype ?? '') || /\.m3u8?(\?|$)/i.test(up.finalUrl);
    // Type MIME générique sans extension : le début du flux décide (jamais pour un segment typé, ni une lecture partielle).
    const sniff = !asText && isGenericContentType(ctype) && !range && up.res.status === 200 && !!up.res.body;
    if (asText || sniff) {
      const declared = Number(up.res.headers.get('content-length'));
      if (asText && Number.isFinite(declared) && declared > MAX_PLAYLIST_BYTES) { await up.res.body?.cancel(); res.status(502).end(); return; }
      const reader = up.res.body?.getReader();
      if (!reader) { if (asText) { res.status(200).setHeader('Content-Type', ctype ?? 'application/octet-stream').send(Buffer.alloc(0)); } else res.end(); return; }
      // Client parti : on annule la lecture amont tout de suite (rien n'est téléchargé pour personne).
      let gone = false;
      const onClose = () => { if (res.writableEnded) return; gone = true; void reader.cancel().catch(() => undefined); };
      res.on('close', onClose);
      const head: Buffer[] = [];
      try {
        if (sniff) {
          // Prélecture limitée : on garde les octets lus pour ne pas abîmer un contenu qui n'est finalement pas une playlist.
          let n = 0, ended = false;
          while (n < 16 && !ended && !gone) { const r = await reader.read(); if (r.done) ended = true; else { head.push(Buffer.from(r.value.buffer, r.value.byteOffset, r.value.byteLength)); n += r.value.byteLength; } }
          if (gone) { res.off?.('close', onClose); return; }
          if (!startsLikePlaylist(Buffer.concat(head))) {
            res.off?.('close', onClose);
            const first = Buffer.concat(head);
            res.status(up.res.status);
            res.setHeader('Content-Type', mediaContentType(ctype, up.finalUrl, first, 'application/octet-stream')!);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            for (const h of ['content-length', 'accept-ranges']) { const x = up.res.headers.get(h); if (x) res.setHeader(h, x); }
            async function* replay() {
              try {
                if (first.length) yield first;
                while (!ended) { const r = await reader!.read(); if (r.done) break; yield Buffer.from(r.value.buffer, r.value.byteOffset, r.value.byteLength); }
              } finally { await reader!.cancel().catch(() => undefined); }
            }
            const stream = Readable.from(replay(), { objectMode: false });
            stream.on('error', () => res.destroy());
            res.on('close', () => stream.destroy());
            stream.pipe(res);
            return;
          }
        }
        const read = await readBounded(reader, MAX_PLAYLIST_BYTES, head, () => gone);
        res.off?.('close', onClose);
        if (!read.ok) {
          if (read.reason === 'cancelled') { this.trace('lecture de la playlist interrompue : client parti', up.finalUrl, 'client_closed'); return; }
          this.trace('playlist amont trop volumineuse', up.finalUrl, 'too_large');
          res.status(502).end(); return;
        }
        const buf = read.buf;
        const text = buf.toString('utf8');
        if (looksLikePlaylist(ctype, up.finalUrl, text.slice(0, 16))) {
          // URL relatives au point d'entrée : …/play/<jeton>/index.m3u8 et …/seg/<jeton>/<blob> partagent le même préfixe /iptv/.
          const body = rewritePlaylist(text, up.finalUrl, (abs, kind) =>
            ctx?.direct && kind === 'media' && canGoDirect(abs, ctx.secrets, this.relay.allowCleartextDirect) ? abs : `../../seg/${token}/${this.relay.encryptUpstream(abs, sid)}`);
          res.status(200).setHeader('Content-Type', PLAYLIST_TYPE).send(body);
          return;
        }
        res.status(200).setHeader('Content-Type', ctype ?? 'application/octet-stream').send(buf);
      } catch (e) {
        res.off?.('close', onClose);
        if (gone) return;
        const d = diagnoseError(e);
        this.trace(`lecture de la playlist interrompue [${d}] ${DIAG_LABELS[d]}`, up.finalUrl, d);
        if (!res.headersSent) res.status(502).setHeader('Content-Type', 'text/plain').send(`provider_error:${d}`);
        else res.destroy();
      }
      return;
    }
    res.status(up.res.status);
    res.setHeader('Content-Type', mediaContentType(ctype, up.finalUrl, undefined, 'video/mp2t')!);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    for (const h of ['content-length', 'content-range', 'accept-ranges']) { const x = up.res.headers.get(h); if (x) res.setHeader(h, x); }
    if (!up.res.body) { res.end(); return; }
    const stream = Readable.fromWeb(up.res.body as never);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }
}
