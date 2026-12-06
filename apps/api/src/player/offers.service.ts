import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { SupabaseService } from '../supabase/supabase.service.js';
import { ConnectionsService } from './connections.service.js';

export interface OfferRow {
  id: string; code: string; name: string; description: string | null; kind: 'trial' | 'paid'; connection_id: string | null; inherits_from: string | null; bouquet_id: string | null;
  duration_days: number; price_cents: number; currency: string; max_devices: number; features: string[]; is_active: boolean; sort_order: number;
}
const COLS = 'id,code,name,description,kind,connection_id,inherits_from,bouquet_id,duration_days,price_cents,currency,max_devices,features,is_active,sort_order';
const uuid = z.uuid();
export const offerSchema = z.object({
  code: z.string().regex(/^[a-z0-9_]{2,40}$/, 'Code : minuscules, chiffres et _'),
  name: z.string().trim().min(1).max(80), description: z.string().max(400).nullish(),
  kind: z.enum(['trial', 'paid']), connectionId: uuid.nullish(), inheritsFrom: uuid.nullish(), bouquetId: uuid.nullish(),
  durationDays: z.number().int().min(1).max(3650), priceCents: z.number().int().min(0).max(100_000_000).default(0), currency: z.string().length(3).default('XOF'),
  maxDevices: z.number().int().min(1).max(20).default(1), features: z.array(z.string().max(120)).max(20).default([]), isActive: z.boolean().default(false), sortOrder: z.number().int().default(0),
});
export type OfferInput = z.infer<typeof offerSchema>;

/**
 * Offres IPTV : ce que le client reçoit (connexion + bouquet), pour combien de temps et à quel prix.
 * Le test gratuit, l'abonnement payé et l'activation manuelle s'appuient sur la même description.
 * Un essai peut « hériter » de la connexion et du bouquet d'une offre payante (même contenu), sauf choix explicite contraire.
 */
@Injectable()
export class OffersService {
  constructor(private readonly db: SupabaseService, private readonly connections: ConnectionsService) {}

  async list(): Promise<OfferRow[]> {
    const { data } = await this.db.admin.from('iptv_offers').select(COLS).order('sort_order', { ascending: true }).limit(200);
    return (data ?? []) as unknown as OfferRow[];
  }
  async byId(id: string): Promise<OfferRow | null> {
    const { data } = await this.db.admin.from('iptv_offers').select(COLS).eq('id', id).maybeSingle();
    return (data as unknown as OfferRow | null) ?? null;
  }
  async byCode(code: string): Promise<OfferRow | null> {
    const { data } = await this.db.admin.from('iptv_offers').select(COLS).eq('code', code).maybeSingle();
    return (data as unknown as OfferRow | null) ?? null;
  }

  /** Connexion et bouquet effectifs d'une offre (héritage inclus), SEULEMENT si la connexion existe et est active. */
  async resolve(offer: OfferRow): Promise<{ connectionId: string; bouquetId: string | null } | null> {
    const parent = offer.inherits_from ? await this.byId(offer.inherits_from) : null;
    const connectionId = offer.connection_id ?? parent?.connection_id ?? null;
    if (!connectionId) return null;
    const c = await this.connections.get(connectionId);
    if (!c?.is_active) return null;
    return { connectionId, bouquetId: offer.bouquet_id ?? (offer.inherits_from ? parent?.bouquet_id ?? null : null) };
  }

  /** Offres payantes réellement vendables : actives, tarifées, avec une connexion active. Jamais d'identifiant ni d'adresse de connexion. */
  async catalogue() {
    const out: { code: string; name: string; description: string | null; durationDays: number; priceCents: number; currency: string; maxDevices: number; features: string[] }[] = [];
    for (const o of await this.list()) {
      if (o.kind !== 'paid' || !o.is_active || o.price_cents <= 0) continue;
      if (!(await this.resolve(o))) continue;
      out.push({ code: o.code, name: o.name, description: o.description, durationDays: o.duration_days, priceCents: o.price_cents, currency: (o.currency ?? '').trim(), maxDevices: o.max_devices, features: o.features ?? [] });
    }
    return out;
  }

  private async check(i: OfferInput, selfId: string | null) {
    if (i.kind === 'trial' && i.priceCents !== 0) throw new BadRequestException('Un essai est gratuit : prix 0');
    if (i.kind === 'paid' && i.isActive && i.priceCents <= 0) throw new BadRequestException("Une offre payante proposée doit avoir un prix");
    if (!i.connectionId && !i.inheritsFrom) throw new BadRequestException('Choisissez une connexion, ou une offre dont hériter');
    if (i.connectionId && !(await this.connections.get(i.connectionId))) throw new BadRequestException('Connexion introuvable');
    if (i.bouquetId && !(await this.db.admin.from('bouquets').select('id').eq('id', i.bouquetId).maybeSingle()).data) throw new BadRequestException('Bouquet introuvable');
    if (i.inheritsFrom) {
      if (i.kind !== 'trial') throw new BadRequestException("Seul un essai peut hériter d'une autre offre");
      if (i.inheritsFrom === selfId) throw new BadRequestException('Une offre ne peut pas hériter d\'elle-même');
      const p = await this.byId(i.inheritsFrom);
      if (!p || p.kind !== 'paid') throw new BadRequestException('Héritage : choisissez une offre payante existante');
    }
  }
  private row(i: OfferInput) {
    return { name: i.name, description: i.description ?? null, kind: i.kind, connection_id: i.connectionId ?? null, inherits_from: i.inheritsFrom ?? null, bouquet_id: i.bouquetId ?? null,
      duration_days: i.durationDays, price_cents: i.kind === 'trial' ? 0 : i.priceCents, currency: i.currency.toUpperCase(), max_devices: i.maxDevices, features: i.features, is_active: i.isActive, sort_order: i.sortOrder };
  }
  async create(actor: string, i: OfferInput) {
    await this.check(i, null);
    if (await this.byCode(i.code)) throw new BadRequestException('Ce code d\'offre existe déjà');
    const { data, error } = await this.db.admin.from('iptv_offers').insert({ code: i.code, ...this.row(i) }).select(COLS).maybeSingle();
    if (error || !data) throw new BadRequestException('Création de l\'offre impossible');
    await this.db.admin.from('audit_logs').insert({ actor_id: actor, action: 'create', entity: 'iptv_offers', entity_id: (data as { id: string }).id, meta: { code: i.code, kind: i.kind } });
    return data as unknown as OfferRow;
  }
  async update(actor: string, id: string, i: Omit<OfferInput, 'code'>) {
    const cur = await this.byId(id); if (!cur) throw new NotFoundException('Offre introuvable');
    if (cur.kind !== i.kind) throw new BadRequestException("Le type d'une offre ne se change pas : créez-en une nouvelle");
    await this.check({ ...i, code: cur.code }, id);
    await this.db.admin.from('iptv_offers').update(this.row({ ...i, code: cur.code })).eq('id', id);
    await this.db.admin.from('audit_logs').insert({ actor_id: actor, action: 'update', entity: 'iptv_offers', entity_id: id, meta: { code: cur.code } });
    return this.byId(id);
  }
}
