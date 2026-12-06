import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { IptvRelayService } from '../iptv/iptv-relay.service.js';
import { redact } from '../iptv/redact.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { parseM3u } from './m3u.js';
import { normalizeServer, XtreamClient, XtreamError, type Fetcher } from './xtream.js';

export type ConnectionKind = 'xtream' | 'm3u';
export interface ConnectionRow {
  id: string; name: string; kind: ConnectionKind; host_hint: string | null; delivery: 'auto' | 'relay'; allowed_countries: string[]; blocked_countries: string[];
  is_active: boolean; source_confirmed_at: string; last_checked_at: string | null; last_status: string | null; created_at: string;
}
/** Secrets déchiffrés : ne quittent jamais ce module (jamais renvoyés par une API, jamais dans un journal). */
export type ConnectionSecrets = { kind: 'xtream'; server: string; username: string; password: string } | { kind: 'm3u'; url: string } | { kind: 'm3u'; content: string };

export interface ConnectionInput {
  name: string; kind: ConnectionKind; server?: string; username?: string; password?: string; url?: string; content?: string;
  delivery?: 'auto' | 'relay'; allowedCountries?: string[]; blockedCountries?: string[]; confirmSourceAuthorized: boolean;
}
const PUBLIC_COLS = 'id,name,kind,host_hint,delivery,allowed_countries,blocked_countries,is_active,source_confirmed_at,last_checked_at,last_status,created_at';
const MAX_M3U_FILE = 8_000_000;

/** Connexions IPTV : identifiants et URL chiffrés (AES-256-GCM, liés à l'identifiant de la connexion). Jamais lus en clair hors du serveur. */
@Injectable()
export class ConnectionsService {
  /** Récupération réseau (contrôle d'adresses internes, redirections suivies à la main). Remplaçable en test. */
  fetcher: Fetcher;
  constructor(private readonly db: SupabaseService, private readonly relay: IptvRelayService) {
    this.fetcher = async (url) => {
      const { res } = await this.relay.fetchUpstream(url);
      return { ok: res.ok, status: res.status, json: () => res.json(), text: () => res.text() };
    };
  }

  private box() {
    if (!this.relay.cfg) throw new ServiceUnavailableException("Chiffrement indisponible : IPTV_ENABLED=on et IPTV_SECRET_KEY sont requis sur le serveur");
    return this.relay.cfg.box;
  }
  private audit(actor: string, action: string, id: string, meta: Record<string, unknown>) {
    return this.db.admin.from('audit_logs').insert({ actor_id: actor, action, entity: 'iptv_connections', entity_id: id, meta });
  }

  async create(actor: string, i: ConnectionInput): Promise<ConnectionRow> {
    if (i.confirmSourceAuthorized !== true) throw new BadRequestException("Confirmez que cette connexion est une source autorisée");
    const box = this.box();
    const id = randomUUID();
    let secrets: ConnectionSecrets; let host: string | null = null;
    if (i.kind === 'xtream') {
      if (!i.server || !i.username || !i.password) throw new BadRequestException("Serveur, nom d'utilisateur et mot de passe sont requis");
      try { const server = normalizeServer(i.server); host = new URL(server).host; secrets = { kind: 'xtream', server, username: i.username, password: i.password }; }
      catch (e) { throw new BadRequestException((e as Error).message); }
    } else if (i.content) {
      if (i.content.length > MAX_M3U_FILE) throw new BadRequestException('Fichier M3U trop volumineux');
      if (!/^\s*#EXTM3U/i.test(i.content)) throw new BadRequestException("Ce fichier n'est pas une playlist M3U");
      secrets = { kind: 'm3u', content: i.content };
    } else {
      if (!i.url || !/^https?:\/\//i.test(i.url)) throw new BadRequestException("L'URL de la playlist doit commencer par http:// ou https://");
      try { host = new URL(i.url).host; } catch { throw new BadRequestException('URL invalide'); }
      secrets = { kind: 'm3u', url: i.url };
    }
    const row = {
      id, name: i.name.trim().slice(0, 80), kind: i.kind, secret_enc: box.encrypt(JSON.stringify(secrets), id), host_hint: host, delivery: i.delivery ?? 'auto',
      allowed_countries: (i.allowedCountries ?? []).map((c) => c.toUpperCase()), blocked_countries: (i.blockedCountries ?? []).map((c) => c.toUpperCase()),
      source_confirmed_by: actor, source_confirmed_at: new Date().toISOString(), created_by: actor,
    };
    const { error } = await this.db.admin.from('iptv_connections').insert(row);
    if (error) throw new BadRequestException('Création impossible (migration 0010 appliquée ?)');
    await this.audit(actor, 'create', id, { kind: i.kind, host, name: row.name }); // jamais d'identifiant ni d'URL complète
    return (await this.get(id))!;
  }

  async list(): Promise<ConnectionRow[]> {
    const { data } = await this.db.admin.from('iptv_connections').select(PUBLIC_COLS).order('created_at', { ascending: false }).limit(500);
    return (data ?? []) as unknown as ConnectionRow[];
  }
  async get(id: string): Promise<ConnectionRow | null> {
    const { data } = await this.db.admin.from('iptv_connections').select(PUBLIC_COLS).eq('id', id).maybeSingle();
    return (data as unknown as ConnectionRow | null) ?? null;
  }

  /** Déchiffre les secrets d'une connexion. À n'utiliser que pour parler au fournisseur. */
  async secrets(id: string): Promise<{ row: ConnectionRow; secrets: ConnectionSecrets } | null> {
    const { data } = await this.db.admin.from('iptv_connections').select(`${PUBLIC_COLS},secret_enc`).eq('id', id).maybeSingle();
    if (!data) return null;
    const { secret_enc, ...row } = data as unknown as ConnectionRow & { secret_enc: string };
    try { return { row, secrets: JSON.parse(this.box().decrypt(secret_enc, id)) as ConnectionSecrets }; }
    catch { throw new ServiceUnavailableException('Connexion illisible (clé de chiffrement modifiée ?)'); }
  }

  xtream(s: ConnectionSecrets): XtreamClient {
    if (s.kind !== 'xtream') throw new BadRequestException("Cette connexion n'est pas de type Xtream Codes");
    return new XtreamClient(s.server, s.username, s.password, this.fetcher);
  }

  async update(actor: string, id: string, p: { name?: string; isActive?: boolean; delivery?: 'auto' | 'relay'; allowedCountries?: string[]; blockedCountries?: string[] }) {
    const patch: Record<string, unknown> = {};
    if (p.name !== undefined) patch.name = p.name.trim().slice(0, 80);
    if (p.isActive !== undefined) patch.is_active = p.isActive;
    if (p.delivery) patch.delivery = p.delivery;
    if (p.allowedCountries) patch.allowed_countries = p.allowedCountries.map((c) => c.toUpperCase());
    if (p.blockedCountries) patch.blocked_countries = p.blockedCountries.map((c) => c.toUpperCase());
    if (Object.keys(patch).length === 0) return this.get(id);
    const { data } = await this.db.admin.from('iptv_connections').update(patch).eq('id', id).select('id');
    if (!data || data.length === 0) throw new NotFoundException('Connexion introuvable');
    await this.audit(actor, 'update', id, { fields: Object.keys(patch) });
    return this.get(id);
  }

  /** Teste la connexion : Xtream = authentification et expiration ; M3U = lecture et nombre d'éléments. Le résultat n'expose aucun identifiant. */
  async test(actor: string, id: string): Promise<{ ok: boolean; message: string; details?: Record<string, unknown> }> {
    const c = await this.secrets(id);
    if (!c) throw new NotFoundException('Connexion introuvable');
    let out: { ok: boolean; message: string; details?: Record<string, unknown> };
    try {
      if (c.secrets.kind === 'xtream') {
        const x = this.xtream(c.secrets);
        const info = await x.info();
        const cats = await x.categories('live').catch(() => []);
        out = { ok: info.active, message: info.active ? 'Connexion Xtream Codes valide' : `Compte ${info.status}`, details: { status: info.status, expiresAt: info.expiresAt, maxConnections: info.maxConnections, activeConnections: info.activeConnections, liveCategories: cats.length } };
      } else {
        const text = 'content' in c.secrets ? c.secrets.content : await (await this.fetcher(c.secrets.url)).text();
        const r = parseM3u(text, (u) => u.slice(-8));
        out = r.entries.length > 0 ? { ok: true, message: 'Playlist M3U lue', details: { items: r.entries.length, live: r.entries.filter((e) => e.type === 'live').length, movies: r.entries.filter((e) => e.type === 'movie').length, series: r.entries.filter((e) => e.type === 'series').length, ignored: r.skipped } }
          : { ok: false, message: 'Playlist vide ou illisible' };
      }
    } catch (e) {
      const msg = e instanceof XtreamError ? e.message : 'Serveur injoignable ou adresse refusée';
      out = { ok: false, message: redact(msg) };
    }
    await this.db.admin.from('iptv_connections').update({ last_checked_at: new Date().toISOString(), last_status: out.ok ? 'ok' : out.message.slice(0, 120) }).eq('id', id);
    await this.audit(actor, 'test', id, { ok: out.ok });
    return out;
  }

  async remove(actor: string, id: string) {
    const { data } = await this.db.admin.from('device_activations').select('id').eq('connection_id', id).limit(1);
    if ((data ?? []).length > 0) throw new BadRequestException('Cette connexion est utilisée par des activations : désactivez-la plutôt que de la supprimer');
    await this.db.admin.from('iptv_connections').delete().eq('id', id);
    await this.audit(actor, 'delete', id, {});
  }
}
