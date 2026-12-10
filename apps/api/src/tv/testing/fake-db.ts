/** Base en mémoire pour les tests (exclue du build). Imite le sous-ensemble de l'API Supabase utilisé par les modules TV et accès. */
type Row = Record<string, unknown>;
type Result = { data: unknown; error: null | { message: string } };
const PK: Record<string, string[]> = {
  channel_favorites: ['user_id', 'channel_id'], channel_history: ['user_id', 'channel_id'], iptv_match_channels: ['match_id', 'channel_id'],
  trials: ['user_id'], app_settings: ['key'], plan_channels: ['plan_id', 'channel_id'],
};

class Query implements PromiseLike<Result> {
  private filters: ((r: Row) => boolean)[] = [];
  private op: 'select' | 'insert' | 'upsert' | 'delete' | 'update' = 'select';
  private payload: Row[] = []; private patch: Row = {};
  private cols: string[] | null = null;
  private limitN = Infinity; private ord: { k: string; asc: boolean } | null = null; private mode: 'maybe' | null = null;
  constructor(private readonly db: FakeDb, private readonly table: string) {}

  /** Comme la vraie base : une liste de colonnes simple limite les champs renvoyés (une relation imbriquée renvoie la ligne entière). */
  select(cols?: string) { if (cols && /^[\w\s,]+$/.test(cols) && cols.trim() !== '*') this.cols = cols.split(',').map((c) => c.trim()).filter(Boolean); return this; }
  eq(k: string, v: unknown) { this.filters.push((r) => r[k] === v); return this; }
  in(k: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[k])); return this; }
  is(k: string, v: unknown) { this.filters.push((r) => (r[k] ?? null) === v); return this; }
  ilike(k: string, v: string) { this.filters.push((r) => String(r[k] ?? '').toLowerCase() === v.toLowerCase()); return this; }
  gte(k: string, v: string) { this.filters.push((r) => String(r[k] ?? '') >= v); return this; }
  lt(k: string, v: string) { this.filters.push((r) => r[k] != null && String(r[k]) < v); return this; }
  order(k: string, o?: { ascending?: boolean; nullsFirst?: boolean }) { this.ord = { k, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.limitN = n; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  single() { return this.maybeSingle(); }
  insert(rows: Row | Row[]) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  upsert(rows: Row | Row[], _o?: unknown) { this.op = 'upsert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  delete() { this.op = 'delete'; return this; }

  private violates(t: Row[], row: Row): string | null {
    const hit = (this.db.uniques[this.table] ?? []).find((u) => u.cols.every((c) => row[c] != null) && (u.where?.(row) ?? true)
      && t.some((r) => u.cols.every((c) => r[c] === row[c]) && (u.where?.(r) ?? true)));
    return hit ? hit.cols.join('+') : null;
  }

  private run(): Result {
    const t = (this.db.tables[this.table] ??= []);
    const match = (r: Row) => this.filters.every((f) => f(r));
    if (this.op === 'insert') {
      const rows: Row[] = [];
      for (const p of this.payload) {
        const row: Row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...(this.db.defaults[this.table]?.() ?? {}), ...p };
        const dup = this.violates(t, row) ?? (PK[this.table] && t.some((r) => PK[this.table]!.every((k) => r[k] === row[k])) ? 'pk' : null);
        if (dup) return { data: null, error: { message: `duplicate key (${this.table}: ${dup})` } };
        t.push(row); rows.push(row);
      }
      return { data: this.pick(rows), error: null };
    }
    if (this.op === 'upsert') {
      const pk = PK[this.table] ?? ['id'];
      for (const p of this.payload) { const i = t.findIndex((r) => pk.every((k) => r[k] === p[k])); if (i >= 0) t[i] = { ...t[i], ...p }; else t.push({ ...p }); }
      return { data: null, error: null };
    }
    if (this.op === 'update') { const hit = t.filter(match); for (const r of hit) Object.assign(r, this.patch); return { data: this.pick(hit), error: null }; }
    if (this.op === 'delete') { this.db.tables[this.table] = t.filter((r) => !match(r)); return { data: null, error: null }; }
    let rows = t.filter(match);
    if (this.ord) { const { k, asc } = this.ord; rows = [...rows].sort((a, b) => String(a[k] ?? '').localeCompare(String(b[k] ?? '')) * (asc ? 1 : -1)); }
    return { data: this.pick(rows.slice(0, this.limitN)), error: null };
  }
  private pick(rows: Row[]) {
    const proj = this.cols ? rows.map((r) => Object.fromEntries(this.cols!.filter((c) => c in r).map((c) => [c, r[c]]))) : rows;
    return this.mode ? (proj[0] ?? null) : proj;
  }
  then<A, B>(ok?: ((v: Result) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => this.run()).then(ok, bad);
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  /** Règles d'unicité (comme les index uniques de la base) : une violation renvoie une erreur, pas une exception. */
  uniques: Record<string, { cols: string[]; where?: (r: Row) => boolean }[]> = {};
  /** Valeurs par défaut posées par la base (ex. `started_at default now()`). */
  defaults: Record<string, () => Row> = {
    subscriptions: () => ({ started_at: new Date().toISOString() }),
    iptv_connections: () => ({ is_active: true, delivery: 'auto', allowed_countries: [], blocked_countries: [] }),
    device_activations: () => ({ status: 'active', max_devices: 1 }),
    device_registry: () => ({ status: 'active' }),
    payments: () => ({ status: 'pending' }),
    iptv_offers: () => ({ is_active: false, features: [], max_devices: 1 }),
    bouquets: () => ({ is_active: true, category_filter: { live: [], movie: [], series: [] } }),
  };
  admin = { from: (t: string) => new Query(this, t) };
  seed(table: string, rows: Row[]) { (this.tables[table] ??= []).push(...rows); return this; }
}
