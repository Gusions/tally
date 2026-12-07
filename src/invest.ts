/* Investments: one ledger of transactions (the "Investing Trades" tab) from which holdings are computed.
   Nothing here is stored: shares, average cost and results always come from the ledger. */

export type TxType = 'buy' | 'sell' | 'div' | 'int' | 'tax' | 'split' | 'in';

export interface Tx {
  date: string;    // iso yyyy-mm-dd
  type: TxType;
  asset: string;   // name as written in the sheet
  ticker: string;
  isin: string;
  shares: number | null; // null = not written (older rows); for split = ratio (2 = 2-for-1)
  price: number | null;
  amount: number;  // gross, positive; for tax a negative amount is a refund
  fee: number;     // positive
  tax: number;     // positive (withholding, capital-gains tax); negative = refund
  id: string;      // broker transaction id, for de-duplication
}

const TYPES: [RegExp, TxType][] = [
  [/^(|acquist[oi]|buy|purchase|piano( di accumulo)?|savings ?plan|sparplan|pac)$/, 'buy'],
  [/^(vendit[ae]|sell|sale)$/, 'sell'],
  [/^(dividend[oi]?|dividends?|cedola|coupon)$/, 'div'],
  [/^(interess[ei]|interests?)$/, 'int'],
  [/^(tass[ae]|tax(es)?|imposta( di)? bollo|bollo|stamp duty)$/, 'tax'],
  [/^(split|frazionamento)$/, 'split'],
  [/^(trasferimento( in)?|transfer( in)?|deposito titoli)$/, 'in']
];
/** Type column of the sheet → type; unknown words return null (the row is skipped, not guessed). */
export function parseType(v: any): TxType | null {
  const s = String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  for (const [re, t] of TYPES) if (re.test(s)) return t;
  return null;
}

export interface Holding {
  key: string;
  asset: string;
  ticker: string;
  isin: string;
  shares: number | null; // null when some buy or sell has no quantity
  cost: number;          // cost basis of the shares still held (weighted average cost, fees included)
  avg: number | null;    // cost / shares
  bought: number;        // total paid for purchases, fees included
  realized: number;      // gains realised on sales (net of fees, before taxes)
  income: number;        // dividends, net of withholding
  fees: number;
  taxes: number;
  buys: number;
  sells: number;
  first: string;
  last: string;
  open: boolean;
}

export interface Sale { date: string; key: string; asset: string; ticker: string; isin: string; shares: number | null; price: number | null; proceeds: number; basis: number | null; gain: number | null; tax: number }

export interface Portfolio {
  holdings: Holding[];
  sales: Sale[];         // newest first   // open first (largest cost first), then closed
  interest: number;      // cash interest, net
  cashTax: number;       // taxes not tied to one holding (stamp duty, tax optimisation)
  fees: number;
  taxes: number;         // all taxes, holdings included
  realized: number;
  income: number;        // dividends + interest, net
  cost: number;          // cost basis of open holdings
  netIn: number;         // money put in: purchases (with fees) minus sale proceeds (net of fees)
  qtyKnown: boolean;
}

const EPS = 1e-6;
const r2 = (x: number) => Math.round(x * 100) / 100;

/** Rows that name the same instrument (same ISIN, ticker or name) are joined, so older rows with only a ticker
    and imported rows with only an ISIN end up in one holding. */
export function instrumentKeys(tx: Tx[]): (t: Tx) => string {
  const parent: Record<string, string> = {};
  const find = (k: string): string => { while (parent[k] && parent[k] !== k) k = parent[k]; return k; };
  const join = (a: string, b: string) => { const x = find(a), y = find(b); if (x !== y) parent[y] = x; };
  const ids = (t: Tx) => [t.isin && 'i:' + t.isin.toUpperCase(), t.ticker && 't:' + t.ticker.toUpperCase(), t.asset && 'n:' + t.asset.trim().toLowerCase()].filter(Boolean) as string[];
  tx.forEach(t => { const k = ids(t); k.forEach(x => { if (!parent[x]) parent[x] = x; }); for (let i = 1; i < k.length; i++) join(k[0], k[i]); });
  return (t: Tx) => { const k = ids(t); return k.length ? find(k[0]) : ''; };
}

const isCash = (t: Tx) => !t.isin && !t.ticker && !t.asset;

/** Holdings as of `until` (inclusive, iso date; '' = all). */
export function portfolio(all: Tx[], until = ''): Portfolio {
  const tx = all.filter(t => !until || t.date <= until).slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const keyOf = instrumentKeys(all);
  const H: Record<string, Holding> = {};
  const P: Portfolio = { holdings: [], sales: [], interest: 0, cashTax: 0, fees: 0, taxes: 0, realized: 0, income: 0, cost: 0, netIn: 0, qtyKnown: true };
  for (const t of tx) {
    P.fees += t.fee; P.taxes += t.tax;
    if (t.type === 'int' || (isCash(t) && (t.type === 'div'))) { P.interest += t.amount - t.tax; continue; }
    if (t.type === 'tax' && isCash(t)) { P.cashTax += t.amount + t.tax; P.taxes += t.amount; continue; }
    if (isCash(t)) continue;
    const k = keyOf(t);
    const h = H[k] = H[k] || { key: k, asset: t.asset, ticker: t.ticker, isin: t.isin, shares: 0, cost: 0, avg: null, bought: 0, realized: 0, income: 0, fees: 0, taxes: 0, buys: 0, sells: 0, first: t.date, last: t.date, open: false };
    if (t.asset) h.asset = t.asset; if (t.ticker) h.ticker = t.ticker; if (t.isin) h.isin = t.isin;
    h.last = t.date; h.fees += t.fee; h.taxes += t.tax;
    if (t.type === 'buy' || t.type === 'in') {
      const paid = t.amount + t.fee;
      h.cost += paid; if (t.type === 'buy') { h.bought += paid; h.buys++; P.netIn += paid; }
      if (t.shares == null) h.shares = null; else if (h.shares != null) h.shares += Math.abs(t.shares);
    } else if (t.type === 'sell') {
      h.sells++;
      const got = t.amount - t.fee; P.netIn -= got;
      const q = t.shares == null ? null : Math.abs(t.shares);
      const sale: Sale = { date: t.date, key: k, asset: h.asset, ticker: h.ticker, isin: h.isin, shares: q, price: t.price ?? (q ? t.amount / q : null), proceeds: r2(got), basis: null, gain: null, tax: t.tax };
      P.sales.push(sale);
      if (q == null || h.shares == null || h.shares <= EPS) { h.shares = h.shares == null || q == null ? null : h.shares; continue; }
      const part = Math.min(1, q / h.shares), basis = h.cost * part;
      sale.basis = r2(basis); sale.gain = r2(got - basis);
      h.realized += got - basis; h.cost -= basis; h.shares -= q;
      if (h.shares <= EPS) { h.shares = 0; h.cost = 0; }
    } else if (t.type === 'split') {
      if (h.shares != null && t.shares) h.shares *= t.shares;
    } else if (t.type === 'div') {
      h.income += t.amount - t.tax;
    } else if (t.type === 'tax') {
      h.taxes += t.amount;
      P.taxes += t.amount;
    }
  }
  P.holdings = Object.values(H).map(h => {
    h.open = h.shares == null ? h.cost > 0.005 : h.shares > EPS;
    if (!h.open && h.shares != null) h.cost = 0;
    h.avg = h.shares && h.shares > EPS ? h.cost / h.shares : null;
    (['cost', 'bought', 'realized', 'income', 'fees', 'taxes'] as const).forEach(f => h[f] = r2(h[f]));
    if (h.shares == null) P.qtyKnown = false;
    return h;
  }).sort((a, b) => (+b.open - +a.open) || b.cost - a.cost || b.bought - a.bought);
  P.sales.reverse();
  P.realized = r2(P.holdings.reduce((s, h) => s + h.realized, 0));
  P.income = r2(P.interest + P.holdings.reduce((s, h) => s + h.income, 0));
  P.cost = r2(P.holdings.filter(h => h.open).reduce((s, h) => s + h.cost, 0));
  P.interest = r2(P.interest); P.cashTax = r2(P.cashTax); P.fees = r2(P.fees); P.taxes = r2(P.taxes); P.netIn = r2(P.netIn);
  return P;
}

/* ----- Trade Republic CSV export ("Transaktionsexport" / "Esportazione operazioni") ----- */

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = [], f = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; }
      else f += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === ';') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(f); f = ''; if (row.length > 1 || row[0] !== '') out.push(row); row = []; }
    else f += c;
  }
  if (f !== '' || row.length) { row.push(f); out.push(row); }
  return out;
}

export interface TrImport {
  tx: Tx[];                                // investment rows, oldest first
  skipped: { kind: string; n: number }[];  // rows that are not investments (transfers, card payments …), by type
  unknown: string[];                       // types Tally does not know yet (shown to the user, never guessed)
  rows: number;
  from: string;
  to: string;
}

export class CsvError extends Error { constructor(public code: string) { super(code); } }

const n = (v: string) => { const x = parseFloat(String(v ?? '').trim()); return isNaN(x) ? 0 : x; };
const nOrNull = (v: string) => { const s = String(v ?? '').trim(); if (!s) return null; const x = parseFloat(s); return isNaN(x) ? null : x; };

/** Reads the export. Only columns about investments are used: names of counterparties, IBANs and descriptions are never kept. */
export function parseTradeRepublic(text: string): TrImport {
  const rows = parseCsv(text);
  if (!rows.length) throw new CsvError('empty');
  const head = rows[0].map(h => h.trim().toLowerCase());
  const col = (k: string) => head.indexOf(k);
  const need = ['date', 'category', 'type', 'amount', 'transaction_id'];
  if (need.some(k => col(k) < 0)) throw new CsvError('format');
  const get = (r: string[], k: string) => { const i = col(k); return i >= 0 ? (r[i] ?? '').trim() : ''; };
  const res: TrImport = { tx: [], skipped: [], unknown: [], rows: rows.length - 1, from: '', to: '' };
  const skip: Record<string, number> = {};
  const unk = new Set<string>();
  for (const r of rows.slice(1)) {
    const date = get(r, 'date').slice(0, 10) || get(r, 'datetime').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!res.from || date < res.from) res.from = date;
    if (!res.to || date > res.to) res.to = date;
    const cat = get(r, 'category').toUpperCase(), type = get(r, 'type').toUpperCase();
    const amount = n(get(r, 'amount')), fee = Math.abs(n(get(r, 'fee'))), tax = -n(get(r, 'tax'));
    const base = { date, asset: get(r, 'name'), ticker: '', isin: get(r, 'symbol').toUpperCase(), price: nOrNull(get(r, 'price')), fee: 0, tax: 0, id: get(r, 'transaction_id') };
    const shares = nOrNull(get(r, 'shares'));
    if (cat === 'TRADING' && (type === 'BUY' || type === 'SELL')) {
      res.tx.push({ ...base, type: type === 'BUY' ? 'buy' : 'sell', shares: shares == null ? null : Math.abs(shares), amount: Math.abs(amount), fee, tax });
    } else if (/DIVIDEND/.test(type) && !/CORRECT|CANCEL|STORN/.test(type)) {
      res.tx.push({ ...base, type: 'div', shares: shares == null ? null : Math.abs(shares), price: null, amount: Math.abs(amount), tax });
    } else if (type === 'INTEREST_PAYMENT') {
      res.tx.push({ ...base, asset: '', isin: '', price: null, type: 'int', shares: null, amount, tax });
    } else if (type === 'TAX_OPTIMIZATION' || /TAX/.test(type)) {
      // stamp duty and tax adjustments live in the tax column; a positive value is a refund
      const v = tax || -amount;
      if (Math.abs(v) < 0.005) { skip[type] = (skip[type] || 0) + 1; continue; }
      res.tx.push({ ...base, asset: '', isin: '', price: null, type: 'tax', shares: null, amount: v, tax: 0 });
    } else if (cat === 'DELIVERY' || /TRANSFER|INPAYMENT|PAYOUT|CARD|PAYMENT|MIGRATION|REFERRAL/.test(type) || cat === 'CASH') {
      const k = type === 'MIGRATION' ? 'migration' : /TRANSFER|INPAYMENT|PAYOUT/.test(type) ? 'transfer' : /CARD/.test(type) ? 'card' : 'other';
      skip[k] = (skip[k] || 0) + 1;
      if (k === 'other') unk.add(cat + '/' + type);
    } else {
      unk.add(cat + '/' + type);
    }
  }
  res.tx.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  res.skipped = Object.entries(skip).map(([kind, n]) => ({ kind, n })).sort((a, b) => b.n - a.n);
  res.unknown = [...unk];
  return res;
}

/** Splits imported rows into those already in the sheet and new ones. Rows with an ID match on the ID; older sheet
    rows without one match on date, instrument and amount (with or without the fee). */
export function dedupe(imported: Tx[], sheet: Tx[]): { fresh: Tx[]; known: Tx[] } {
  const ids = new Set(sheet.map(t => t.id).filter(Boolean));
  const keyOf = instrumentKeys([...sheet, ...imported]);
  const loose = sheet.filter(t => !t.id).map(t => ({ t, k: keyOf(t), used: false }));
  const fresh: Tx[] = [], known: Tx[] = [];
  for (const t of imported) {
    if (t.id && ids.has(t.id)) { known.push(t); continue; }
    const k = keyOf(t);
    const m = loose.find(x => !x.used && x.t.date === t.date && x.t.type === t.type && (isCash(t) || x.k === k)
      && [t.amount, t.amount + t.fee, t.amount - t.fee].some(a => Math.abs(a - x.t.amount) < 0.015));
    if (m) { m.used = true; known.push(t); } else fresh.push(t);
  }
  return { fresh, known };
}

/** Ticker for each ISIN, learnt from sheet rows that carry both. */
export function tickerMap(sheet: Tx[]): Record<string, string> {
  const m: Record<string, string> = {}; const keyOf = instrumentKeys(sheet);
  const byKey: Record<string, string> = {};
  sheet.forEach(t => { if (t.ticker) byKey[keyOf(t)] = t.ticker; });
  sheet.forEach(t => { if (t.isin && byKey[keyOf(t)]) m[t.isin.toUpperCase()] = byKey[keyOf(t)]; });
  return m;
}

export const SHEET_COLUMNS = ['Month', 'Date', 'Asset', 'Ticker', 'Amount (€)', 'Fee', 'Type', 'Shares', 'Price', 'ISIN', 'Tax', 'ID'];
const TYPE_WORD: Record<'it' | 'en', Record<TxType, string>> = {
  it: { buy: 'Acquisto', sell: 'Vendita', div: 'Dividendo', int: 'Interessi', tax: 'Tassa', split: 'Split', in: 'Trasferimento' },
  en: { buy: 'Buy', sell: 'Sell', div: 'Dividend', int: 'Interest', tax: 'Tax', split: 'Split', in: 'Transfer in' }
};
export const typeWord = (t: TxType, lang: 'it' | 'en') => TYPE_WORD[lang][t];

/** Tab-separated rows in the sheet's column order, ready to paste at the bottom of "Investing Trades".
    `comma` writes decimals with a comma (Italian-locale spreadsheets would read "1.5" as text). */
export function toSheetRows(tx: Tx[], lang: 'it' | 'en', comma: boolean, tickers: Record<string, string> = {}): string {
  const num = (x: number | null, d: number) => x == null ? '' : (comma ? x.toFixed(d).replace('.', ',') : x.toFixed(d)).replace(/([.,]\d*?[1-9])0+$|[.,]0+$/, '$1');
  const cell = (s: string) => s.replace(/[\t\r\n]/g, ' ');
  return tx.map(t => [
    t.date.slice(0, 7) + '-01', t.date, cell(t.asset), cell(t.ticker || tickers[t.isin] || ''), num(t.amount, 2), t.fee ? num(t.fee, 2) : '',
    typeWord(t.type, lang), num(t.shares, 6), num(t.price, 4), t.isin, t.tax ? num(t.tax, 2) : '', t.id
  ].join('\t')).join('\n');
}

/** Transactions imported from the broker and saved by Tally replace the sheet's own rows for the period they cover:
    sheet rows without an ID dated inside the import's range are older hand-typed copies of the same trades. */
export interface Imported { from: string; to: string; tx: Tx[] }
export function withImported(sheet: Tx[], imp: Imported | null): Tx[] {
  if (!imp || !imp.tx.length) return sheet;
  const ids = new Set(imp.tx.map(t => t.id));
  const keep = sheet.filter(t => t.id ? !ids.has(t.id) : (t.date < imp.from || t.date > imp.to));
  return [...keep, ...imp.tx].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
}
/** Adds a newer export to the saved one (same IDs are replaced, the covered range grows). */
export function mergeImported(old: Imported | null, add: TrImport, tickers: Record<string, string> = {}): Imported {
  const m = new Map<string, Tx>(); (old?.tx || []).forEach(t => m.set(t.id || t.date + t.type + t.amount, t));
  add.tx.forEach(t => { const x = { ...t, ticker: t.ticker || tickers[t.isin] || '' }; m.set(x.id || x.date + x.type + x.amount, x); });
  const tx = [...m.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const from = [old?.from, add.from].filter(Boolean).sort()[0] || '', to = [old?.to, add.to].filter(Boolean).sort().pop() || '';
  return { from, to, tx };
}
