// Migration unique : aligne les identifiants d'équipes ESPN sur « <sport>:<id> » et fusionne les doublons
// (un même club créé une fois par compétition). Les matchs sont repointés vers l'équipe conservée.
import { createClient } from '@supabase/supabase-js';
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
const DRY = process.argv.includes('--dry');
const { data: sports } = await db.from('sports').select('id,slug');
const pathOf = { football: 'soccer', basketball: 'basketball', tennis: 'tennis', mma: 'mma', baseball: 'baseball', 'american-football': 'football', 'ice-hockey': 'hockey', volleyball: 'volleyball', rugby: 'rugby', cricket: 'cricket' };
const slugOf = new Map(sports.map((s) => [s.id, s.slug]));
const teams = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await db.from('teams').select('id,sport_id,external_ids').not('external_ids->>espn', 'is', null).range(from, from + 999);
  if (error) throw error; teams.push(...data); if (data.length < 1000) break;
}
const groups = new Map(); // nouvelle clé -> [équipes]
for (const t of teams) {
  const old = t.external_ids.espn; const id = old.split(':').pop();
  const path = pathOf[slugOf.get(t.sport_id)] ?? 'x';
  const isAth = old.startsWith('ath:');
  const key = isAth ? `ath-${path}:${id}` : `${path}:${id}`;
  (groups.get(key) ?? groups.set(key, []).get(key)).push(t);
}
let renamed = 0, merged = 0;
for (const [key, list] of groups) {
  const keep = list[0];
  for (const dup of list.slice(1)) {
    merged++;
    if (DRY) continue;
    for (const col of ['home_team_id', 'away_team_id']) {
      const r = await db.from('matches').update({ [col]: keep.id }).eq(col, dup.id); if (r.error) throw r.error;
    }
    const f = await db.from('favorites').update({ ref_id: keep.id }).eq('kind', 'team').eq('ref_id', dup.id); if (f.error && !/duplicate/.test(f.error.message)) throw f.error;
    const d = await db.from('teams').delete().eq('id', dup.id); if (d.error) throw d.error;
  }
  if (keep.external_ids.espn !== key) { renamed++; if (!DRY) { const r = await db.from('teams').update({ external_ids: { ...keep.external_ids, espn: key } }).eq('id', keep.id); if (r.error) throw r.error; } }
}
console.log(`${DRY ? '[simulation] ' : ''}équipes ESPN: ${teams.length} -> ${groups.size} ; doublons fusionnés: ${merged} ; clés renommées: ${renamed}`);
