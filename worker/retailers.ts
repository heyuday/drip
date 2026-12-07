// Where "Shop" links go. Items name a store (catalog/retailers.json); the link is that
// store's own search for the product, so it survives product-page churn. Affiliate
// tracking is added here, in one place:
//   AMAZON_TAG   -> Amazon Associates tag (&tag=...)
//   SKIMLINKS_ID -> wraps every other store link through Skimlinks, which pays
//                   commission across thousands of retailers with one signup.
import data from '../catalog/retailers.json';
import type { Env, Item } from './types';

interface Store { id: string; name: string; tier: string; search: string; checked: boolean }
const STORES = new Map((data.stores as Store[]).map((s) => [s.id, s]));

export const TIERS = ['budget', 'mid', 'premium'] as const;
export type Tier = typeof TIERS[number];

function norm(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function searchUrl(template: string, q: string): string {
  const inPath = template.indexOf('{q}') < (template.indexOf('?') === -1 ? Infinity : template.indexOf('?'));
  const enc = inPath ? encodeURIComponent(q) : encodeURIComponent(q).replace(/%20/g, '+');
  return template.replace('{q}', enc);
}

function google(q: string) {
  return `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(q).replace(/%20/g, '+')}`;
}

export function storeName(it: Item): string {
  if (it.store && STORES.has(it.store)) return STORES.get(it.store)!.name;
  if (it.url) {
    try {
      const host = new URL(it.url).hostname.replace(/^www\d?\./, '');
      if (host.startsWith('google.')) return 'Google Shopping';
      return it.brand;
    } catch { /* fall through */ }
  }
  return 'Google Shopping';
}

// Stores that sell many brands: search "brand + men's/women's + product" there.
const MULTI = new Set(['amazon', 'walmart', 'target', 'asos', 'jcpenney', 'kohls', 'macys', 'nordstrom', 'nordstromrack',
  'ssense_men', 'ssense_women', 'farfetch', 'urbanoutfitters', 'shein']);

export function itemUrl(it: Item, env: Env, gender?: 'men' | 'women'): string {
  let url = it.url;
  if (!url) {
    const store = it.store ? STORES.get(it.store) : undefined;
    const multi = !store || MULTI.has(store.id);
    // On a brand's own store, search just the product name.
    const own = !multi && (norm(store!.name).includes(norm(it.brand)) || norm(it.brand).includes(norm(store!.name)));
    const brand = /^amazon$/i.test(it.brand) ? '' : it.brand;
    const who = multi && gender && !/\b(men|women)'?s\b/i.test(it.name) && !/ssense/.test(store?.id || '')
      ? (gender === 'men' ? "men's" : "women's") : '';
    const q = (own ? it.name : [brand, who, it.name].filter(Boolean).join(' ')).trim();
    url = store ? searchUrl(store.search, q) : google([it.brand, who, it.name].filter(Boolean).join(' '));
  }
  return affiliate(url, env);
}

function affiliate(url: string, env: Env): string {
  let host = '';
  try { host = new URL(url).hostname; } catch { return url; }
  if (/(^|\.)amazon\.com$/.test(host)) {
    return env.AMAZON_TAG ? `${url}${url.includes('?') ? '&' : '?'}tag=${encodeURIComponent(env.AMAZON_TAG)}` : url;
  }
  if (env.SKIMLINKS_ID && !/google\./.test(host)) {
    return `https://go.skimresources.com/?id=${encodeURIComponent(env.SKIMLINKS_ID)}&xs=1&url=${encodeURIComponent(url)}`;
  }
  return url;
}
