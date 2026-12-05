import { describe, expect, it } from 'vitest';
import { resolveCountry } from './geo.js';

describe('resolveCountry', () => {
  it('mode header : lit l’en-tête du proxy et ignore le profil', () => {
    expect(resolveCountry({ 'cf-ipcountry': 'sn' }, 'US', 'header')).toBe('SN');
  });
  it('mode header : sans en-tête => pays inconnu (refus par défaut), le profil est ignoré', () => {
    expect(resolveCountry({}, 'SN', 'header')).toBeNull();
  });
  it('rejette les valeurs invalides ou non résolues par le CDN', () => {
    expect(resolveCountry({ 'cf-ipcountry': 'XX' }, null, 'header')).toBeNull();
    expect(resolveCountry({ 'cf-ipcountry': 'T1' }, null, 'header')).toBeNull();
    expect(resolveCountry({ 'cf-ipcountry': 'SENEGAL' }, null, 'header')).toBeNull();
  });
  it('mode profile (dev) : lit le profil et ignore les en-têtes', () => {
    expect(resolveCountry({ 'cf-ipcountry': 'US' }, 'sn', 'profile')).toBe('SN');
    expect(resolveCountry({}, null, 'profile')).toBeNull();
  });
});
