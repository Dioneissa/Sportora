import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { parseXmltv, parseXmltvTime, upcoming, xmltvText } from './xmltv.js';

const NOW = Date.parse('2026-12-07T18:00:00Z');
const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<tv generator-info-name="test">\n<channel id="TF1.fr"><display-name>TF1</display-name></channel>\n${body}\n</tv>`;
const prog = (ch: string, start: string, stop: string, title: string, desc?: string) =>
  `<programme start="${start}" stop="${stop}" channel="${ch}"><title lang="fr">${title}</title>${desc ? `<desc lang="fr">${desc}</desc>` : ''}</programme>`;

describe('XMLTV — dates', () => {
  it('lit les fuseaux, les secondes facultatives et refuse le reste', () => {
    expect(parseXmltvTime('20261207190000 +0100')).toBe(Date.parse('2026-12-07T18:00:00Z'));
    expect(parseXmltvTime('20261207190000 -0530')).toBe(Date.parse('2026-12-08T00:30:00Z'));
    expect(parseXmltvTime('202612071900')).toBe(Date.parse('2026-12-07T19:00:00Z'));   // sans fuseau : UTC
    expect(parseXmltvTime('20261207')).toBe(Date.parse('2026-12-07T00:00:00Z'));
    expect(parseXmltvTime('hier soir')).toBeNull();
    expect(parseXmltvTime(undefined)).toBeNull();
  });
});

describe('XMLTV — lecture', () => {
  it('garde les programmes de la fenêtre utile, triés, avec entités et CDATA décodées', () => {
    const g = parseXmltv(xml([
      prog('TF1.fr', '20261207190000 +0100', '20261207200000 +0100', 'Le Journal &amp; la météo', 'Les titres &#233;tonnants'),      // 18:00–19:00 UTC : en cours
      prog('TF1.fr', '20261207200000 +0100', '20261207213000 +0100', '<![CDATA[Film <du soir>]]>'),                                 // suivant
      prog('TF1.fr', '20261201100000 +0100', '20261201110000 +0100', 'Vieux programme'),                                            // hors fenêtre (passé)
      prog('TF1.fr', '20261230100000 +0100', '20261230110000 +0100', 'Trop loin'),                                                 // hors fenêtre (futur)
      prog('M6.fr', '20261207190000 +0100', '20261207200000 +0100', 'Autre chaîne'),
    ].join('\n')), { now: NOW });
    const tf1 = g.get('tf1.fr')!;
    expect(tf1.map((p) => p.title)).toEqual(['Le Journal & la météo', 'Film <du soir>']);
    expect(tf1[0]).toMatchObject({ description: 'Les titres étonnants', start: '2026-12-07T18:00:00.000Z', end: '2026-12-07T19:00:00.000Z' });
    expect(tf1[1]!.description).toBeNull();
    expect(g.get('m6.fr')!.length).toBe(1);
  });
  it('ignore les programmes invalides sans échouer (dates absentes, fin avant début, chaîne absente)', () => {
    const g = parseXmltv(xml([
      '<programme channel="X"><title>sans dates</title></programme>',
      prog('X', '20261207200000 +0100', '20261207190000 +0100', 'fin avant début'),
      '<programme start="20261207190000 +0100" stop="20261207200000 +0100"><title>sans chaîne</title></programme>',
      prog('X', '20261207190000 +0100', '20261207200000 +0100', 'valide'),
    ].join('\n')), { now: NOW });
    expect(g.get('x')!.map((p) => p.title)).toEqual(['valide']);
    expect(parseXmltv('pas du xml du tout').size).toBe(0);
  });
  it('plafonne les programmes par chaîne (mémoire)', () => {
    const many = Array.from({ length: 200 }, (_, i) => prog('Z', `2026120719${String(i % 60).padStart(2, '0')}00 +0100`, `2026120720${String(i % 60).padStart(2, '0')}00 +0100`, `P${i}`)).join('\n');
    expect(parseXmltv(xml(many), { now: NOW, perChannel: 25 }).get('z')!.length).toBe(25);
  });
  it('programme en cours et suivants : ce qui est terminé est écarté, limite respectée, chaîne inconnue = vide', () => {
    const g = parseXmltv(xml([
      prog('TF1.fr', '20261207170000 +0100', '20261207175500 +0100', 'Terminé'),     // 16:00–16:55 UTC
      prog('TF1.fr', '20261207185000 +0100', '20261207200000 +0100', 'En cours'),    // 17:50–19:00 UTC
      prog('TF1.fr', '20261207200000 +0100', '20261207210000 +0100', 'Suivant'),
      prog('TF1.fr', '20261207210000 +0100', '20261207220000 +0100', 'Encore'),
    ].join('\n')), { now: NOW });
    expect(upcoming(g, 'TF1.fr', NOW).map((p) => p.title)).toEqual(['En cours', 'Suivant', 'Encore']);
    expect(upcoming(g, 'tf1.FR', NOW, 2).map((p) => p.title)).toEqual(['En cours', 'Suivant']);
    expect(upcoming(g, 'inconnue', NOW)).toEqual([]);
  });
  it('un fichier de 150 000 programmes est réduit à la fenêtre utile en un temps raisonnable', () => {
    const rows: string[] = [];
    for (let c = 0; c < 1500; c++) for (let p = 0; p < 100; p++) {
      const day = 1 + (p % 28), h = String(p % 24).padStart(2, '0');
      rows.push(prog(`c${c}`, `202612${String(day).padStart(2, '0')}${h}0000 +0000`, `202612${String(day).padStart(2, '0')}${h}3000 +0000`, `Programme ${c}-${p}`));
    }
    const t0 = Date.now();
    const g = parseXmltv(xml(rows.join('\n')), { now: NOW });
    expect(Date.now() - t0).toBeLessThan(8_000);
    let kept = 0; for (const l of g.values()) kept += l.length;
    expect(kept).toBeGreaterThan(0); expect(kept).toBeLessThan(150_000 / 4);   // l'essentiel (hors fenêtre) n'est pas conservé
  });
});

describe('XMLTV — gzip', () => {
  it('décompresse un fichier .xml.gz (détection par signature) et lit un XML brut', () => {
    const raw = Buffer.from(xml(prog('TF1.fr', '20261207190000 +0100', '20261207200000 +0100', 'Compressé')), 'utf8');
    expect(parseXmltv(xmltvText(gzipSync(raw)), { now: NOW }).get('tf1.fr')![0]!.title).toBe('Compressé');
    expect(parseXmltv(xmltvText(raw), { now: NOW }).get('tf1.fr')![0]!.title).toBe('Compressé');
  });
  it('refuse une bombe de décompression', () => {
    const bomb = gzipSync(Buffer.alloc(5_000_000, 0x20));
    expect(() => xmltvText(bomb, 1_000_000)).toThrow();
  });
});
