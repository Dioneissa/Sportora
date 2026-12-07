import { describe, expect, it } from 'vitest';
import { parseM3u } from './m3u.js';

const id = (u: string) => `id:${u.slice(-12)}`;

describe('M3U — variantes de balises', () => {
  it('lit les attributs entre guillemets, entre apostrophes et sans guillemets', () => {
    const r = parseM3u(`#EXTM3U\n#EXTINF:-1 tvg-id="a.fr" tvg-logo='https://l/a.png' group-title=Sport tvg-chno=7,Chaîne A\nhttp://h/a.m3u8\n`, id);
    expect(r.entries[0]).toMatchObject({ name: 'Chaîne A', tvgId: 'a.fr', logo: 'https://l/a.png', group: 'Sport', chno: 7 });
  });
  it('une virgule ou une apostrophe dans une valeur ne coupe pas le titre au mauvais endroit', () => {
    const r = parseM3u(`#EXTM3U\n#EXTINF:-1 group-title="Cinéma, Séries" tvg-name="L'Équipe",L'Équipe 21 — direct, HD\nhttp://h/e.m3u8\n`, id);
    expect(r.entries[0]).toMatchObject({ name: "L'Équipe 21 — direct, HD", group: 'Cinéma, Séries' });
  });
  it('« tvg-id » n\'est pas lu dans « xtvg-id » ; un titre vide retombe sur tvg-name, puis « Sans nom »', () => {
    const r = parseM3u(`#EXTM3U\n#EXTINF:-1 xtvg-id="faux" tvg-name="Nom attribut",\nhttp://h/1.m3u8\n#EXTINF:-1,\nhttp://h/2.m3u8\n`, id);
    expect(r.entries[0]).toMatchObject({ name: 'Nom attribut', tvgId: null });
    expect(r.entries[1]!.name).toBe('Sans nom');
  });
  it('accepte BOM, fins de ligne Windows et Mac classiques, #EXTGRP, et lignes inutiles', () => {
    const r = parseM3u(`﻿#EXTM3U\r\n#EXTGRP:Infos\r\n#EXTINF:-1,Info 1\r\nhttp://h/i1.m3u8\r\n\r\n#COMMENT quelconque\r\n#EXTINF:-1 group-title="Autre",Info 2\r\nhttp://h/i2.m3u8\r\n`, id);
    expect(r.entries.map((e) => [e.name, e.group])).toEqual([['Info 1', 'Infos'], ['Info 2', 'Autre']]);
  });
  it('plusieurs guides XMLTV annoncés, séparés par des virgules ; seules les adresses http(s) sont gardées', () => {
    const r = parseM3u(`#EXTM3U url-tvg="https://g.test/a.xml.gz, https://g.test/b.xml,ftp://non" \n#EXTINF:-1,A\nhttp://h/a\n`, id);
    expect(r.epgUrls).toEqual(['https://g.test/a.xml.gz', 'https://g.test/b.xml']);
    expect(r.epgUrl).toBe('https://g.test/a.xml.gz');
    expect(parseM3u(`#EXTM3U x-tvg-url="https://g.test/x.xml"\n`, id).epgUrl).toBe('https://g.test/x.xml');
    expect(parseM3u('#EXTM3U\n', id)).toMatchObject({ epgUrl: null, epgUrls: [] });
  });
  it('ignore ce qui n\'est pas http(s) et les URL sans description, et les compte', () => {
    const r = parseM3u(`#EXTM3U\nhttp://h/orphelin.m3u8\n#EXTINF:-1,A\nrtmp://h/a\n#EXTINF:-1,B\nfile:///etc/passwd\n#EXTINF:-1,C\nhttps://h/c.m3u8\n`, id);
    expect(r.entries.map((e) => e.name)).toEqual(['C']); expect(r.skipped).toBe(3);
  });
  it('classe films, séries et directs ; numéro de chaîne invalide ignoré ; logo non http ignoré', () => {
    const r = parseM3u(`#EXTM3U\n#EXTINF:-1 tvg-chno="abc" tvg-logo="data:image/png;base64,AAA",Direct\nhttp://h/live/u/p/1.m3u8\n#EXTINF:-1,Film\nhttp://h/movie/u/p/2.mkv\n#EXTINF:-1,Série\nhttp://h/series/u/p/3.mp4\n`, id);
    expect(r.entries.map((e) => e.type)).toEqual(['live', 'movie', 'series']);
    expect(r.entries[0]).toMatchObject({ logo: null }); expect(r.entries[0]).not.toHaveProperty('chno');
  });
  it('plafond d\'entrées respecté', () => {
    const text = '#EXTM3U\n' + Array.from({ length: 10 }, (_, i) => `#EXTINF:-1,C${i}\nhttp://h/${i}.m3u8\n`).join('');
    const r = parseM3u(text, id, 4);
    expect(r.entries.length).toBe(4); expect(r.skipped).toBe(6);
  });
});

describe('M3U — grosse playlist', () => {
  it('120 000 chaînes : toutes lues correctement, dans un temps raisonnable', () => {
    const N = 120_000;
    const parts = ['#EXTM3U url-tvg="https://g.test/guide.xml"\n'];
    for (let i = 0; i < N; i++) parts.push(`#EXTINF:-1 tvg-id="c${i}" tvg-name="Chaîne ${i}" tvg-logo="https://l.test/${i}.png" group-title="Groupe ${i % 50}",Chaîne ${i}\nhttp://h.test/live/u/p/${i}.m3u8\n`);
    const text = parts.join('');
    const t0 = Date.now();
    const r = parseM3u(text, id, 200_000);
    const ms = Date.now() - t0;
    expect(r.entries.length).toBe(N); expect(r.skipped).toBe(0);
    expect(r.entries[N - 1]).toMatchObject({ name: `Chaîne ${N - 1}`, tvgId: `c${N - 1}`, group: `Groupe ${(N - 1) % 50}` });
    expect(new Set(r.entries.map((e) => e.group)).size).toBe(50);
    expect(ms).toBeLessThan(8_000); // marge très large : la mesure réelle est de l'ordre d'une seconde
  });
});
