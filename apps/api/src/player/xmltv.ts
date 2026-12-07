/**
 * Guide des programmes XMLTV. Pur : aucune requête réseau.
 * Un fichier XMLTV peut peser des dizaines de Mo : on ne garde que les programmes utiles (fenêtre autour de « maintenant »),
 * plafonnés par chaîne, au lieu de conserver tout le fichier en mémoire.
 */
import { gunzipSync } from 'node:zlib';

export interface XmltvProgram { title: string; description: string | null; start: string; end: string }
/** Programmes par identifiant de chaîne XMLTV (insensible à la casse), triés par heure de début. */
export type XmltvGuide = Map<string, XmltvProgram[]>;

export interface XmltvOptions { now?: number; pastMs?: number; futureMs?: number; perChannel?: number }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') { const n = e[1]!.toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, ' ').trim();
}

/** « 20261207183000 +0100 » (fuseau facultatif, secondes facultatives) → ms depuis 1970, ou null. */
export function parseXmltvTime(raw: string | undefined): number | null {
  const m = /^\s*(\d{4})(\d{2})(\d{2})(\d{2})?(\d{2})?(\d{2})?\s*(?:([+-])(\d{2}):?(\d{2}))?\s*$/.exec(raw ?? '');
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00', sign, oh = '00', om = '00'] = m;
  const utc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (!Number.isFinite(utc)) return null;
  const off = sign ? (sign === '-' ? -1 : 1) * (Number(oh) * 60 + Number(om)) * 60_000 : 0; // sans fuseau : UTC (norme XMLTV)
  return utc - off;
}

const PROGRAMME = /<programme\b([^>]*)>([\s\S]*?)<\/programme\s*>/gi;
const ATTR = /([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const firstTag = (body: string, tag: string): string | null => {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'i').exec(body);
  return m ? decode(m[1]!) || null : null;
};

export function parseXmltv(xml: string, o: XmltvOptions = {}): XmltvGuide {
  const now = o.now ?? Date.now();
  const from = now - (o.pastMs ?? 2 * 3_600_000), to = now + (o.futureMs ?? 36 * 3_600_000), cap = o.perChannel ?? 60;
  const guide: XmltvGuide = new Map();
  PROGRAMME.lastIndex = 0;
  for (let m = PROGRAMME.exec(xml); m; m = PROGRAMME.exec(xml)) {
    const attrs: Record<string, string> = {};
    ATTR.lastIndex = 0;
    for (let a = ATTR.exec(m[1]!); a; a = ATTR.exec(m[1]!)) attrs[a[1]!.toLowerCase()] = decode(a[2] ?? a[3] ?? '');
    const channel = attrs.channel?.toLowerCase();
    const start = parseXmltvTime(attrs.start), end = parseXmltvTime(attrs.stop);
    if (!channel || start === null || end === null || end <= start || end < from || start > to) continue; // hors fenêtre : jamais conservé
    const list = guide.get(channel) ?? []; guide.set(channel, list);
    if (list.length >= cap) continue;
    list.push({ title: firstTag(m[2]!, 'title') ?? 'Programme', description: firstTag(m[2]!, 'desc'), start: new Date(start).toISOString(), end: new Date(end).toISOString() });
  }
  for (const l of guide.values()) l.sort((a, b) => a.start.localeCompare(b.start));
  return guide;
}

/** Octets reçus (XML brut ou gzip, détecté par sa signature) → texte. Le contenu compressé est borné pour éviter une « bombe de décompression ». */
export function xmltvText(buf: Buffer, maxBytes = 120_000_000): string {
  const raw = buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf, { maxOutputLength: maxBytes }) : buf;
  if (raw.length > maxBytes) throw new Error('guide trop volumineux');
  return raw.toString('utf8');
}

/** Programme en cours et suivants d'une chaîne : ceux qui ne sont pas terminés, dans l'ordre, au plus `limit`. */
export function upcoming(guide: XmltvGuide, channelId: string, now = Date.now(), limit = 6): XmltvProgram[] {
  return (guide.get(channelId.toLowerCase()) ?? []).filter((p) => Date.parse(p.end) > now).slice(0, limit);
}
