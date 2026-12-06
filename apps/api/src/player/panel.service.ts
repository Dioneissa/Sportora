import { BadGatewayException, Injectable, Logger } from '@nestjs/common';

export interface PanelPackage { id: string; name: string; credits: number; duration: string; connections: number }
export interface PanelTemplate { id: string; title: string }
export interface PanelLine { username: string; password: string; url: string | null }

/** Le panel est configuré quand la clé API du revendeur est présente côté serveur (variable ELG_API_KEY). */
export const panelConfigured = () => !!process.env.ELG_API_KEY?.trim();

/**
 * Client de l'API développeur du panel (ELG) : liste des packages/modèles et création d'une ligne.
 * La clé reste côté serveur : elle voyage dans la requête vers le panel, mais n'est jamais renvoyée, journalisée ni stockée.
 * L'adresse du panel est une configuration du serveur (jamais une saisie utilisateur).
 */
@Injectable()
export class PanelService {
  private readonly log = new Logger('Panel');
  private get base() { return process.env.ELG_API_URL?.trim() || 'http://api.elg-26.com/api/dev_api.php'; }
  configured() { return panelConfigured(); }

  private async call(params: Record<string, string>): Promise<unknown> {
    const key = process.env.ELG_API_KEY?.trim();
    if (!key) throw new BadGatewayException({ code: 'panel_not_configured', message: "Le panel n'est pas configuré sur le serveur (clé API absente)" });
    const url = new URL(this.base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('api_key', key);
    let text: string;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000), redirect: 'error' });
      text = await r.text();
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
    } catch (e) {
      this.log.warn(`appel panel impossible (${params.action}/${params.type}) : ${(e as Error).message.replaceAll(key, '***')}`);   // jamais l'URL : elle contient la clé
      throw new BadGatewayException({ code: 'panel_unreachable', message: 'Le panel ne répond pas' });
    }
    try { return JSON.parse(text) as unknown; } catch { throw new BadGatewayException({ code: 'panel_bad_response', message: 'Réponse du panel illisible' }); }
  }
  private first(x: unknown): Record<string, unknown> { return (Array.isArray(x) ? x[0] : x) as Record<string, unknown> ?? {}; }

  async packages(): Promise<PanelPackage[]> {
    const r = await this.call({ action: 'packages', type: 'list' });
    return (Array.isArray(r) ? r : []).map((p: Record<string, unknown>) => ({ id: String(p.id), name: String(p.name ?? ''), credits: Number(p.credits) || 0, duration: `${p.duration ?? ''} ${p.duration_in ?? ''}`.trim(), connections: Number(p.connections) || 1 }));
  }
  async templates(): Promise<PanelTemplate[]> {
    const r = await this.call({ action: 'templates', type: 'list' });
    return (Array.isArray(r) ? r : []).filter((t: Record<string, unknown>) => t.status !== false).map((t: Record<string, unknown>) => ({ id: String(t.id), title: String(t.title ?? '') }));
  }

  /** Crée une ligne (M3U/Xtream) chez le panel. En cas de refus ou d'erreur, aucune ligne n'est considérée comme créée. */
  async createLine(i: { packageId: string; templateId?: string | null; note?: string | null; country?: string | null }): Promise<PanelLine> {
    const params: Record<string, string> = { action: 'user', type: 'create', package_id: i.packageId };
    if (i.templateId) params.template_id = i.templateId;
    if (i.note) params.note = i.note.slice(0, 60);
    if (i.country && /^[A-Za-z]{2}$|^ALL$/i.test(i.country)) params.country = i.country.toUpperCase();
    const r = this.first(await this.call(params));
    if (r.status !== true || typeof r.username !== 'string' || typeof r.password !== 'string' || !r.username || !r.password) {
      const why = typeof r.message === 'string' ? r.message.slice(0, 120) : 'refus du panel';
      throw new BadGatewayException({ code: 'panel_refused', message: `Le panel a refusé de créer la ligne : ${why}` });
    }
    return { username: r.username, password: r.password, url: typeof r.url === 'string' ? r.url : null };
  }
}
