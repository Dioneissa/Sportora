import { BadGatewayException, BadRequestException, Body, Controller, Delete, Get, InternalServerErrorException, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { MinRole } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { IptvRelayService } from './iptv-relay.service.js';

const cc = z.string().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase());
const plan = z.enum(['free', 'monthly', 'quarterly', 'yearly']);
const category = z.enum(['sport', 'football', 'basketball', 'tennis', 'motorsport', 'sports-news', 'general']);
const lang = z.string().regex(/^[a-z]{2,3}$/i).transform((s) => s.toLowerCase());

const channelCreate = z.object({
  externalId: z.string().regex(/^\d{1,12}$/).optional(),            // flux du panel : crée aussi la source « panel »
  name: z.string().trim().min(1).max(120),
  logoUrl: z.string().url().startsWith('https://').max(500).nullish(),
  country: cc.nullish(), languages: z.array(lang).max(10).default([]),
  category: category.nullish(), description: z.string().trim().max(1000).nullish(),
  requiresPlan: plan.default('monthly'), isDemo: z.boolean().default(false),
});
const channelPatch = z.object({
  name: z.string().trim().min(1).max(120), logoUrl: z.string().url().startsWith('https://').max(500).nullable(), country: cc.nullable(),
  languages: z.array(lang).max(10), category: category.nullable(), description: z.string().trim().max(1000).nullable(),
  requiresPlan: plan, isActive: z.boolean(), isDemo: z.boolean(),
}).partial().refine((o) => Object.keys(o).length > 0, { message: 'Aucun champ' });

const sourceBody = z.object({
  kind: z.enum(['panel', 'url']).default('url'),
  providerId: z.uuid().nullish(),
  protocol: z.enum(['hls', 'dash', 'external_link']).default('hls'),
  url: z.string().url().startsWith('https://').max(2000).optional(),   // HTTPS obligatoire ; jamais renvoyée par les routes publiques
  drmScheme: z.string().trim().max(40).nullish(),
  priority: z.number().int().min(0).max(1000).default(100),
  requiresPlan: plan.nullish(),
}).refine((s) => s.kind === 'panel' || !!s.url, { message: 'URL HTTPS requise pour une source par URL' })
  .refine((s) => s.kind === 'url' || s.protocol === 'hls', { message: 'Une source du panel est en HLS' });
const sourcePatch = z.object({ priority: z.number().int().min(0).max(1000), isActive: z.boolean(), requiresPlan: plan.nullable(), drmScheme: z.string().trim().max(40).nullable(), providerId: z.uuid().nullable() })
  .partial().refine((o) => Object.keys(o).length > 0, { message: 'Aucun champ' });

const rightBody = z.object({
  licenseReference: z.string().trim().min(3).max(200),
  sourceId: z.uuid().nullish(),
  allowedCountries: z.array(cc).max(250).default([]),
  blockedCountries: z.array(cc).max(250).default([]),
  validFrom: z.iso.datetime().nullish(),
  validUntil: z.iso.datetime().nullish(),
}).refine((r) => !r.validFrom || !r.validUntil || r.validFrom < r.validUntil, { message: 'validFrom doit précéder validUntil' });

const scheduleBody = z.object({
  channelId: z.uuid(),
  startsAt: z.iso.datetime().nullish(), endsAt: z.iso.datetime().nullish(),
  countries: z.array(cc).max(250).default([]), status: z.enum(['scheduled', 'live', 'ended', 'cancelled']).default('scheduled'),
}).refine((r) => !r.startsAt || !r.endsAt || r.startsAt < r.endsAt, { message: 'startsAt doit précéder endsAt' });

const CHANNEL_ADMIN: string = 'id,panel,external_id,name,logo_url,country,languages,category,description,requires_plan,is_active,is_demo,created_at,'
  + 'sources:channel_sources(id,kind,provider_id,protocol,drm_scheme,priority,requires_plan,is_active),'
  + 'rights:iptv_channel_rights(id,source_id,allowed_countries,blocked_countries,valid_from,valid_until,license_reference)';

/** Administration des chaînes TV. Jamais d'identifiant de panel ni d'URL de source en réponse. */
@Controller('admin/iptv')
export class IptvAdminController {
  constructor(private readonly db: SupabaseService, private readonly relay: IptvRelayService) {}

  @MinRole('admin') @Get('status')
  status() { return { enabled: this.relay.enabled, panelHost: this.relay.cfg?.line?.host ?? null, hasPanelLine: !!this.relay.cfg?.line, demoAllowed: this.relay.allowDemo, playbackTtlSeconds: this.relay.cfg?.ttlSeconds ?? null }; }

  // ───── parcourir le panel (lecture seule)
  @MinRole('admin') @Get('panel/categories')
  async categories() {
    if (!this.relay.cfg?.line) throw new BadRequestException('Ligne de panel non configurée');
    try {
      const j = (await this.relay.panelApi('get_live_categories')) as { category_id: string; category_name: string }[];
      return j.map((c) => ({ id: String(c.category_id), name: c.category_name }));
    } catch { throw new BadGatewayException('Panel injoignable'); }
  }

  @MinRole('admin') @Get('panel/categories/:id/channels')
  async panelChannels(@Param('id') id: string) {
    if (!this.relay.cfg?.line) throw new BadRequestException('Ligne de panel non configurée');
    if (!/^\d{1,10}$/.test(id)) throw new BadRequestException('Catégorie invalide');
    try {
      const j = (await this.relay.panelApi('get_live_streams', { category_id: id })) as { stream_id: number | string; name: string }[];
      return j.map((c) => ({ externalId: String(c.stream_id), name: c.name }));
    } catch { throw new BadGatewayException('Panel injoignable'); }
  }

  // ───── 1. catalogue
  @MinRole('admin') @Get('channels')
  async list() {
    const { data, error } = await this.db.admin.from('iptv_channels').select(CHANNEL_ADMIN).order('name').limit(1000);
    if (error) throw new InternalServerErrorException('Lecture impossible (migrations 0007 et 0008 appliquées ?)');
    // « licensed » est informatif ; la décision reste celle du moteur de droits à la lecture.
    return ((data ?? []) as unknown as { rights?: { license_reference: string }[] }[]).map((c) => ({ ...c, licensed: (c.rights ?? []).some((r) => r.license_reference.trim() !== '') }));
  }

  @MinRole('admin') @Post('channels')
  async create(@Body() raw: unknown) {
    const p = channelCreate.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const d = p.data;
    // Doublon : même nom + même pays refusé (évite les chaînes en double dans le catalogue).
    let dup = this.db.admin.from('iptv_channels').select('id').ilike('name', d.name);
    dup = d.country ? dup.eq('country', d.country) : dup.is('country', null);
    if ((await dup.limit(1)).data?.length) throw new BadRequestException('Une chaîne du même nom et du même pays existe déjà');
    const { data, error } = await this.db.admin.from('iptv_channels').insert({
      external_id: d.externalId ?? `manual-${crypto.randomUUID()}`, name: d.name, logo_url: d.logoUrl ?? null, country: d.country ?? null, languages: d.languages,
      category: d.category ?? null, description: d.description ?? null, requires_plan: d.requiresPlan, is_demo: d.isDemo,
    }).select('id').single();
    if (error) throw new BadRequestException('Création impossible (chaîne du panel déjà enregistrée ?)');
    if (d.externalId) await this.db.admin.from('channel_sources').insert({ channel_id: data.id, kind: 'panel', protocol: 'hls', priority: 100 });
    // Créée SANS droit : aucune licence enregistrée = lisible par personne.
    return { id: data.id, licensed: false };
  }

  @MinRole('admin') @Patch('channels/:id')
  async update(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown) {
    const p = channelPatch.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const m: Record<string, unknown> = { updated_at: new Date().toISOString() }; const d = p.data;
    if (d.name !== undefined) m.name = d.name; if (d.logoUrl !== undefined) m.logo_url = d.logoUrl; if (d.country !== undefined) m.country = d.country;
    if (d.languages !== undefined) m.languages = d.languages; if (d.category !== undefined) m.category = d.category; if (d.description !== undefined) m.description = d.description;
    if (d.requiresPlan !== undefined) m.requires_plan = d.requiresPlan; if (d.isActive !== undefined) m.is_active = d.isActive; if (d.isDemo !== undefined) m.is_demo = d.isDemo;
    const { error } = await this.db.admin.from('iptv_channels').update(m).eq('id', id);
    if (error) throw new BadRequestException('Mise à jour impossible');
    return { ok: true };
  }

  @MinRole('admin') @Delete('channels/:id')
  async remove(@Param('id', new ParseUUIDPipe()) id: string) {
    const { error } = await this.db.admin.from('iptv_channels').delete().eq('id', id); // cascade : sources, droits, programmation
    if (error) throw new BadRequestException('Suppression impossible');
    return { ok: true };
  }

  // ───── 4. sources vidéo (plusieurs par chaîne, par priorité)
  @MinRole('admin') @Post('channels/:id/sources')
  async addSource(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown) {
    const p = sourceBody.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const d = p.data;
    if (d.url) {
      const dup = await this.db.admin.from('channel_sources').select('id').eq('channel_id', id).eq('url', d.url).limit(1);
      if (dup.data?.length) throw new BadRequestException('Cette source existe déjà pour la chaîne');
    }
    const { data, error } = await this.db.admin.from('channel_sources').insert({
      channel_id: id, kind: d.kind, provider_id: d.providerId ?? null, protocol: d.protocol, url: d.kind === 'url' ? d.url : null,
      drm_scheme: d.drmScheme ?? null, priority: d.priority, requires_plan: d.requiresPlan ?? null,
    }).select('id').single();
    if (error) throw new BadRequestException('Ajout impossible (chaîne ou fournisseur introuvable ?)');
    return { id: data.id };
  }

  @MinRole('admin') @Patch('channels/:id/sources/:sid')
  async patchSource(@Param('id', new ParseUUIDPipe()) id: string, @Param('sid', new ParseUUIDPipe()) sid: string, @Body() raw: unknown) {
    const p = sourcePatch.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const d = p.data; const m: Record<string, unknown> = {};
    if (d.priority !== undefined) m.priority = d.priority; if (d.isActive !== undefined) m.is_active = d.isActive; if (d.requiresPlan !== undefined) m.requires_plan = d.requiresPlan;
    if (d.drmScheme !== undefined) m.drm_scheme = d.drmScheme; if (d.providerId !== undefined) m.provider_id = d.providerId;
    const { error } = await this.db.admin.from('channel_sources').update(m).eq('id', sid).eq('channel_id', id);
    if (error) throw new BadRequestException('Mise à jour impossible');
    return { ok: true };
  }

  @MinRole('admin') @Delete('channels/:id/sources/:sid')
  async removeSource(@Param('id', new ParseUUIDPipe()) id: string, @Param('sid', new ParseUUIDPipe()) sid: string) {
    const { error } = await this.db.admin.from('channel_sources').delete().eq('id', sid).eq('channel_id', id);
    if (error) throw new BadRequestException('Suppression impossible');
    return { ok: true };
  }

  // ───── 5. droits (preuve obligatoire ; sourceId = droit propre à une source, sinon toute la chaîne)
  @MinRole('admin') @Post('channels/:id/rights')
  async addRight(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown) {
    const p = rightBody.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    if (p.data.sourceId) {
      const s = await this.db.admin.from('channel_sources').select('id').eq('id', p.data.sourceId).eq('channel_id', id).maybeSingle();
      if (!s.data) throw new BadRequestException('Source introuvable pour cette chaîne');
    }
    const { data, error } = await this.db.admin.from('iptv_channel_rights').insert({
      channel_id: id, source_id: p.data.sourceId ?? null, license_reference: p.data.licenseReference, allowed_countries: p.data.allowedCountries,
      blocked_countries: p.data.blockedCountries, valid_from: p.data.validFrom ?? null, valid_until: p.data.validUntil ?? null,
    }).select('id').single();
    if (error) throw new BadRequestException('Enregistrement impossible (chaîne introuvable ?)');
    return { id: data.id };
  }

  @MinRole('admin') @Delete('channels/:id/rights/:rid')
  async removeRight(@Param('id', new ParseUUIDPipe()) id: string, @Param('rid', new ParseUUIDPipe()) rid: string) {
    const { error } = await this.db.admin.from('iptv_channel_rights').delete().eq('id', rid).eq('channel_id', id);
    if (error) throw new BadRequestException('Suppression impossible');
    return { ok: true };
  }

  // ───── 2. programmation chaîne ↔ match
  @MinRole('admin') @Get('matches/:matchId/channels')
  async linked(@Param('matchId', new ParseUUIDPipe()) matchId: string) {
    const { data, error } = await this.db.admin.from('iptv_match_channels').select('starts_at,ends_at,countries,status,channel:iptv_channels(id,name,is_active)').eq('match_id', matchId);
    if (error) throw new InternalServerErrorException('Lecture impossible');
    return data ?? [];
  }

  @MinRole('admin') @Post('matches/:matchId/channels')
  async link(@Param('matchId', new ParseUUIDPipe()) matchId: string, @Body() raw: unknown) {
    const p = scheduleBody.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const { data: m } = await this.db.admin.from('matches').select('id').eq('id', matchId).maybeSingle();
    if (!m) throw new NotFoundException('Match introuvable');
    const d = p.data; // upsert sur (match, chaîne) : pas de doublon de programmation
    const { error } = await this.db.admin.from('iptv_match_channels').upsert({ match_id: matchId, channel_id: d.channelId, starts_at: d.startsAt ?? null, ends_at: d.endsAt ?? null, countries: d.countries, status: d.status });
    if (error) throw new BadRequestException('Programmation impossible (chaîne introuvable ?)');
    return { ok: true };
  }

  @MinRole('admin') @Delete('matches/:matchId/channels/:channelId')
  async unlink(@Param('matchId', new ParseUUIDPipe()) matchId: string, @Param('channelId', new ParseUUIDPipe()) channelId: string) {
    const { error } = await this.db.admin.from('iptv_match_channels').delete().eq('match_id', matchId).eq('channel_id', channelId);
    if (error) throw new BadRequestException('Suppression impossible');
    return { ok: true };
  }

  // ───── 7. historique des erreurs de lecture
  @MinRole('admin') @Get('errors')
  async errors(@Query('channelId') channelId?: string, @Query('limit') limit?: string) {
    const n = Math.min(Math.max(Number(limit) || 100, 1), 500);
    let q = this.db.admin.from('playback_errors').select('id,channel_id,source_id,match_id,code,message,platform,country,created_at').order('created_at', { ascending: false }).limit(n);
    if (channelId && /^[0-9a-f-]{36}$/i.test(channelId)) q = q.eq('channel_id', channelId);
    const { data, error } = await q;
    if (error) throw new InternalServerErrorException('Lecture impossible');
    return data ?? [];
  }
}
