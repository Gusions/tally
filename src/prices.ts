/* Market prices for the holdings: daily closes from Yahoo Finance (no key needed), kept in prices.json in the plugin
   folder so the dashboard opens with them offline and on the phone. Only ISINs/tickers are sent, never amounts. */
import type { Tx } from './invest';
import { instrumentKeys } from './invest';

export interface Series { symbol: string; currency: string; t: string[]; c: number[] } // iso dates ascending, closes in `currency`
export interface PriceData {
  v: 1;
  symbols: Record<string, string>;              // instrument id (ISIN, else ticker) -> Yahoo symbol ('' = not found)
  series: Record<string, Series>;               // Yahoo symbol -> closes
  fx: Record<string, Series>;                   // currency -> EUR rate series ("USD" -> USDEUR=X)
  updated: number;                              // last successful refresh (ms)
  error?: string;
}
export const emptyPrices = (): PriceData => ({ v: 1, symbols: {}, series: {}, fx: {}, updated: 0 });

export type Get = (url: string) => Promise<any>; // returns parsed JSON or throws

const Y = 'https://query2.finance.yahoo.com';
const iso = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const day = (d: string) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);

/** The id prices are stored under: ISIN when known, else the ticker. */
export const instrumentId = (t: { isin: string; ticker: string }) => (t.isin || t.ticker || '').toUpperCase();

// Exchanges in order of preference for an EUR investor (Xetra first: Trade Republic quotes from German venues).
const PREF = ['.DE', '.F', '.MI', '.AS', '.PA', '.SG', '.MU', '.BE', '.DU', '.HM', '.VI', '.L', ''];
const rank = (sym: string) => { const i = PREF.findIndex(s => s ? sym.toUpperCase().endsWith(s) : !sym.includes('.')); return i < 0 ? 99 : i; };

export async function findSymbol(get: Get, isin: string, ticker: string): Promise<string> {
  for (const q of [isin, ticker].filter(Boolean)) {
    const r = await get(`${Y}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=15&newsCount=0&listsCount=0`);
    const quotes: any[] = (r?.quotes || []).filter((x: any) => x && typeof x.symbol === 'string' && /EQUITY|ETF|MUTUALFUND|CRYPTOCURRENCY|INDEX/.test(x.quoteType || 'EQUITY'));
    if (!quotes.length) continue;
    quotes.sort((a, b) => rank(a.symbol) - rank(b.symbol));
    return quotes[0].symbol;
  }
  return '';
}

/** Daily closes from `from` (iso) to today. */
export async function fetchSeries(get: Get, symbol: string, from: string): Promise<Series> {
  const p1 = day(from) - 86400 * 4, p2 = Math.floor(Date.now() / 1000) + 86400;
  const r = await get(`${Y}/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d&includePrePost=false`);
  const res = r?.chart?.result?.[0];
  if (!res) throw new Error(r?.chart?.error?.description || 'no data for ' + symbol);
  const ts: number[] = res.timestamp || [], cl: (number | null)[] = res.indicators?.quote?.[0]?.close || [];
  let cur = String(res.meta?.currency || 'EUR');
  let k = 1; if (cur === 'GBp' || cur === 'GBX') { cur = 'GBP'; k = 0.01; } else if (cur === 'ILA') { cur = 'ILS'; k = 0.01; }
  const out: Series = { symbol, currency: cur.toUpperCase(), t: [], c: [] };
  ts.forEach((s, i) => { const v = cl[i]; if (v == null || !isFinite(v)) return; const d = iso(s); if (out.t[out.t.length - 1] === d) out.c[out.c.length - 1] = v * k; else { out.t.push(d); out.c.push(v * k); } });
  const live = res.meta?.regularMarketPrice, lt = res.meta?.regularMarketTime;
  if (typeof live === 'number' && typeof lt === 'number') { const d = iso(lt); if (out.t[out.t.length - 1] === d) out.c[out.c.length - 1] = live * k; else if (!out.t.length || d > out.t[out.t.length - 1]) { out.t.push(d); out.c.push(live * k); } }
  return out;
}

/** Merges a newer fetch into the stored series (newer values win on overlapping days). */
export function mergeSeries(old: Series | undefined, add: Series): Series {
  if (!old || old.currency !== add.currency) return add;
  const m = new Map<string, number>(); old.t.forEach((d, i) => m.set(d, old.c[i])); add.t.forEach((d, i) => m.set(d, add.c[i]));
  const t = [...m.keys()].sort(); return { symbol: add.symbol, currency: add.currency, t, c: t.map(d => m.get(d)!) };
}

/** Last value on or before `date` (binary search); null before the first one. */
export function valueAt(s: Series | undefined, date: string): number | null {
  if (!s || !s.t.length || date < s.t[0]) return null;
  let lo = 0, hi = s.t.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (s.t[mid] <= date) lo = mid; else hi = mid - 1; }
  return s.c[lo];
}

/** Price in EUR of an instrument on a date, or null. */
export function eurPrice(P: PriceData | null, id: string, date: string): number | null {
  if (!P) return null;
  const sym = P.symbols[id]; if (!sym) return null;
  const s = P.series[sym]; const v = valueAt(s, date); if (v == null) return null;
  if (!s || s.currency === 'EUR') return v;
  const r = valueAt(P.fx[s.currency], date); return r == null ? null : v * r;
}
export const lastDate = (P: PriceData | null, id: string): string => { const s = P && P.symbols[id] ? P.series[P.symbols[id]] : undefined; return s && s.t.length ? s.t[s.t.length - 1] : ''; };

/** Brings prices up to date for every instrument in the ledger. Fetches only what is missing; keeps what it has on errors. */
export async function refreshPrices(get: Get, tx: Tx[], prev: PriceData, manual: Record<string, string> = {}): Promise<PriceData> {
  const P: PriceData = JSON.parse(JSON.stringify(prev || emptyPrices()));
  P.v = 1; P.symbols = P.symbols || {}; P.series = P.series || {}; P.fx = P.fx || {};
  const keyOf = instrumentKeys(tx);
  const first: Record<string, { id: string; isin: string; ticker: string; from: string }> = {};
  tx.filter(t => (t.isin || t.ticker) && t.type !== 'int').forEach(t => {
    const k = keyOf(t), id = instrumentId(t);
    const f = first[k] = first[k] || { id, isin: t.isin, ticker: t.ticker, from: t.date };
    if (t.isin && !f.isin) { f.isin = t.isin; f.id = instrumentId(t); }
    if (t.ticker && !f.ticker) f.ticker = t.ticker;
    if (t.date < f.from) f.from = t.date;
  });
  const errors: string[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const items = Object.values(first);
  // every id the holding goes by points to the same symbol
  const ids = (f: { isin: string; ticker: string }) => [f.isin, f.ticker].filter(Boolean).map(x => x.toUpperCase());
  for (const f of items) {
    try {
      const man = ids(f).map(x => manual[x]).find(Boolean);
      let sym = man || ids(f).map(x => P.symbols[x]).find(x => x != null && x !== '') || '';
      if (!sym) sym = await findSymbol(get, f.isin, f.ticker);
      ids(f).forEach(x => P.symbols[x] = sym);
      if (!sym) { errors.push((f.isin || f.ticker) + ': not found'); continue; }
      const old = P.series[sym];
      const have = old && old.t.length && old.t[0] <= addDays(f.from, 7) ? old.t[old.t.length - 1] : '';
      if (have >= today) continue;
      const from = have ? new Date(Date.parse(have) - 7 * 864e5).toISOString().slice(0, 10) : f.from;
      P.series[sym] = mergeSeries(have ? old : undefined, await fetchSeries(get, sym, from));
    } catch (e: any) { errors.push((f.isin || f.ticker) + ': ' + String(e?.message ?? e)); }
  }
  // exchange rates for non-EUR quotes
  const need: Record<string, string> = {};
  Object.values(P.series).forEach(s => { if (s.currency !== 'EUR') { const f = s.t[0]; if (!need[s.currency] || f < need[s.currency]) need[s.currency] = f; } });
  for (const [cur, from] of Object.entries(need)) {
    try {
      const old = P.fx[cur];
      const have = old && old.t.length && old.t[0] <= addDays(from, 7) ? old.t[old.t.length - 1] : '';
      if (have >= today) continue;
      const f2 = have ? new Date(Date.parse(have) - 7 * 864e5).toISOString().slice(0, 10) : from;
      P.fx[cur] = mergeSeries(have ? old : undefined, await fetchSeries(get, cur + 'EUR=X', f2));
    } catch (e: any) { errors.push(cur + ': ' + String(e?.message ?? e)); }
  }
  P.updated = Date.now();
  P.error = errors.length ? errors.join('; ') : undefined;
  return P;
}

/** Parses the "ISIN or ticker = Yahoo symbol" lines of the settings. */
export function parseManual(text: string): Record<string, string> {
  const m: Record<string, string> = {};
  String(text || '').split(/\r?\n/).forEach(l => { const x = /^\s*([^=\s]+)\s*=\s*(\S+)\s*$/.exec(l); if (x) m[x[1].toUpperCase()] = x[2]; });
  return m;
}
