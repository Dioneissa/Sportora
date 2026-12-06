/** Base en mémoire pour les tests (exclue du build). Imite le sous-ensemble de l'API Supabase utilisé par le module TV. */
type Row = Record<string, unknown>;
const PK: Record<string, string[]> = { channel_favorites: ['user_id', 'channel_id'], channel_history: ['user_id', 'channel_id'], iptv_match_channels: ['match_id', 'channel_id'] };

class Query implements PromiseLike<{ data: unknown; error: null | { message: string } }> {
  private filters: ((r: Row) => boolean)[] = [];
  private op: 'select' | 'insert' | 'upsert' | 'delete' | 'update' = 'select';
  private payload: Row[] = []; private patch: Row = {};
  private limitN = Infinity; private ord: { k: string; asc: boolean } | null = null; private mode: 'one' | 'maybe' | null = null;
  constructor(private readonly db: FakeDb, private readonly table: string) {}

  select() { return this; }
  eq(k: string, v: unknown) { this.filters.push((r) => r[k] === v); return this; }
  in(k: string, vs: unknown[]) { this.filters.push((r) => vs.includes(r[k])); return this; }
  is(k: string, v: unknown) { this.filters.push((r) => (r[k] ?? null) === v); return this; }
  ilike(k: string, v: string) { this.filters.push((r) => String(r[k] ?? '').toLowerCase() === v.toLowerCase()); return this; }
  order(k: string, o?: { ascending?: boolean }) { this.ord = { k, asc: o?.ascending !== false }; return this; }
  limit(n: number) { this.limitN = n; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  single() { return this.maybeSingle(); }
  insert(rows: Row | Row[]) { this.op = 'insert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  upsert(rows: Row | Row[]) { this.op = 'upsert'; this.payload = Array.isArray(rows) ? rows : [rows]; return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  delete() { this.op = 'delete'; return this; }

  private run() {
    const t = (this.db.tables[this.table] ??= []);
    const match = (r: Row) => this.filters.every((f) => f(r));
    if (this.op === 'insert') { const rows = this.payload.map((p) => ({ id: crypto.randomUUID(), ...p })); t.push(...rows); return { data: this.pick(rows), error: null }; }
    if (this.op === 'upsert') {
      const pk = PK[this.table] ?? ['id'];
      for (const p of this.payload) { const i = t.findIndex((r) => pk.every((k) => r[k] === p[k])); if (i >= 0) t[i] = { ...t[i], ...p }; else t.push({ ...p }); }
      return { data: null, error: null };
    }
    if (this.op === 'update') { for (const r of t.filter(match)) Object.assign(r, this.patch); return { data: null, error: null }; }
    if (this.op === 'delete') { this.db.tables[this.table] = t.filter((r) => !match(r)); return { data: null, error: null }; }
    let rows = t.filter(match);
    if (this.ord) { const { k, asc } = this.ord; rows = [...rows].sort((a, b) => String(a[k] ?? '').localeCompare(String(b[k] ?? '')) * (asc ? 1 : -1)); }
    return { data: this.pick(rows.slice(0, this.limitN)), error: null };
  }
  private pick(rows: Row[]) { return this.mode ? (rows[0] ?? null) : rows; }
  then<A, B>(ok?: ((v: { data: unknown; error: null }) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null) {
    return Promise.resolve().then(() => this.run() as { data: unknown; error: null }).then(ok, bad);
  }
}

export class FakeDb {
  tables: Record<string, Row[]> = {};
  admin = { from: (t: string) => new Query(this, t) };
  seed(table: string, rows: Row[]) { (this.tables[table] ??= []).push(...rows); return this; }
}
