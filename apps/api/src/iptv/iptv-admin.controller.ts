import { BadGatewayException, BadRequestException, Body, Controller, Delete, Get, InternalServerErrorException, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { MinRole } from '../auth/roles.js';
import { SupabaseService } from '../supabase/supabase.service.js';
import { IptvRelayService } from './iptv-relay.service.js';

const cc = z.string().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase());
const channelBody = z.object({ externalId: z.string().regex(/^\d{1,12}$/), name: z.string().trim().min(1).max(120), category: z.string().trim().max(120).optional() });
const rightBody = z.object({
  licenseReference: z.string().trim().min(3).max(200),
  allowedCountries: z.array(cc).max(250).default([]),
  blockedCountries: z.array(cc).max(250).default([]),
  validFrom: z.iso.datetime().nullish(),
  validUntil: z.iso.datetime().nullish(),
}).refine((r) => !r.validFrom || !r.validUntil || r.validFrom < r.validUntil, { message: 'validFrom doit précéder validUntil' });

/** Administration IPTV : chaînes, DROITS par chaîne, associations match ↔ chaîne. Jamais d'identifiant de panel en réponse. */
@Controller('admin/iptv')
export class IptvAdminController {
  constructor(private readonly db: SupabaseService, private readonly relay: IptvRelayService) {}

  @MinRole('admin') @Get('status')
  status() { return { enabled: this.relay.enabled, panelHost: this.relay.cfg?.line.host ?? null, playbackTtlSeconds: this.relay.cfg?.ttlSeconds ?? null }; }

  // ───── parcourir le panel (lecture seule)
  @MinRole('admin') @Get('panel/categories')
  async categories() {
    if (!this.relay.enabled) throw new BadRequestException('Relais IPTV inactif');
    try {
      const j = (await this.relay.panelApi('get_live_categories')) as { category_id: string; category_name: string }[];
      return j.map((c) => ({ id: String(c.category_id), name: c.category_name }));
    } catch { throw new BadGatewayException('Panel injoignable'); }
  }

  @MinRole('admin') @Get('panel/categories/:id/channels')
  async panelChannels(@Param('id') id: string) {
    if (!this.relay.enabled) throw new BadRequestException('Relais IPTV inactif');
    if (!/^\d{1,10}$/.test(id)) throw new BadRequestException('Catégorie invalide');
    try {
      const j = (await this.relay.panelApi('get_live_streams', { category_id: id })) as { stream_id: number | string; name: string }[];
      return j.map((c) => ({ externalId: String(c.stream_id), name: c.name }));
    } catch { throw new BadGatewayException('Panel injoignable'); }
  }

  // ───── chaînes
  @MinRole('admin') @Get('channels')
  async list() {
    const { data, error } = await this.db.admin.from('iptv_channels').select('id,panel,external_id,name,category,is_active,rights:iptv_channel_rights(id,allowed_countries,blocked_countries,valid_from,valid_until,license_reference)').order('name').limit(1000);
    if (error) throw new InternalServerErrorException('Lecture impossible (migration 0007 appliquée ?)');
    // « licensed » = au moins une référence non vide : informatif ; la décision reste celle de checkAccess à la lecture.
    return (data ?? []).map((c) => ({ ...c, licensed: ((c.rights as { license_reference: string }[]) ?? []).some((r) => r.license_reference.trim() !== '') }));
  }

  @MinRole('admin') @Post('channels')
  async create(@Body() raw: unknown) {
    const p = channelBody.safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    // Création INACTIVE-par-droit : sans licence enregistrée, la chaîne n'est lisible par personne.
    const { data, error } = await this.db.admin.from('iptv_channels').insert({ external_id: p.data.externalId, name: p.data.name, category: p.data.category ?? null }).select('id').single();
    if (error) throw new BadRequestException('Création impossible (chaîne déjà enregistrée ?)');
    return { id: data.id, licensed: false };
  }

  @MinRole('admin') @Patch('channels/:id')
  async setActive(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown) {
    const p = z.object({ isActive: z.boolean() }).safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { error } = await this.db.admin.from('iptv_channels').update({ is_active: p.data.isActive }).eq('id', id);
    if (error) throw new BadRequestException('Mise à jour impossible');
    return { ok: true };
  }

  // ───── droits (preuve obligatoire)
  @MinRole('admin') @Post('channels/:id/rights')
  async addRight(@Param('id', new ParseUUIDPipe()) id: string, @Body() raw: unknown) {
    const p = rightBody.safeParse(raw); if (!p.success) throw new BadRequestException(p.error.issues[0]?.message ?? 'Paramètres invalides');
    const { data, error } = await this.db.admin.from('iptv_channel_rights').insert({
      channel_id: id, license_reference: p.data.licenseReference, allowed_countries: p.data.allowedCountries, blocked_countries: p.data.blockedCountries,
      valid_from: p.data.validFrom ?? null, valid_until: p.data.validUntil ?? null,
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

  // ───── associations match ↔ chaîne (choix humain)
  @MinRole('admin') @Get('matches/:matchId/channels')
  async linked(@Param('matchId', new ParseUUIDPipe()) matchId: string) {
    const { data, error } = await this.db.admin.from('iptv_match_channels').select('channel:iptv_channels(id,name,is_active)').eq('match_id', matchId);
    if (error) throw new InternalServerErrorException('Lecture impossible');
    return (data ?? []).map((r) => r.channel);
  }

  @MinRole('admin') @Post('matches/:matchId/channels')
  async link(@Param('matchId', new ParseUUIDPipe()) matchId: string, @Body() raw: unknown) {
    const p = z.object({ channelId: z.uuid() }).safeParse(raw); if (!p.success) throw new BadRequestException('Paramètres invalides');
    const { data: m } = await this.db.admin.from('matches').select('id').eq('id', matchId).maybeSingle();
    if (!m) throw new NotFoundException('Match introuvable');
    const { error } = await this.db.admin.from('iptv_match_channels').upsert({ match_id: matchId, channel_id: p.data.channelId });
    if (error) throw new BadRequestException('Association impossible (chaîne introuvable ?)');
    return { ok: true };
  }

  @MinRole('admin') @Delete('matches/:matchId/channels/:channelId')
  async unlink(@Param('matchId', new ParseUUIDPipe()) matchId: string, @Param('channelId', new ParseUUIDPipe()) channelId: string) {
    const { error } = await this.db.admin.from('iptv_match_channels').delete().eq('match_id', matchId).eq('channel_id', channelId);
    if (error) throw new BadRequestException('Suppression impossible');
    return { ok: true };
  }
}
