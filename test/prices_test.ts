// Run from the repo root: npx esbuild test/prices_test.ts --bundle --platform=node --outfile=/tmp/prices_test.cjs && node /tmp/prices_test.cjs
import { refreshPrices, eurPrice, valueAt, mergeSeries, parseManual, emptyPrices } from '../src/prices';
import type { Tx } from '../src/invest';

let fails = 0;
const eq = (name: string, got: any, want: any) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 1e-9 : JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log('FAIL', name, 'got', JSON.stringify(got), 'want', JSON.stringify(want)); } else console.log('ok  ', name);
};
const ts = (d: string) => Date.parse(d + 'T08:00:00Z') / 1000;
const chart = (sym: string, cur: string, days: [string, number][]) => ({ chart: { result: [{ meta: { currency: cur, symbol: sym }, timestamp: days.map(d => ts(d[0])), indicators: { quote: [{ close: days.map(d => d[1]) }] } }], error: null } });
const calls: string[] = [];
const get = async (url: string) => {
  calls.push(url);
  if (url.includes('/search?q=IE00BK5BQT80')) return { quotes: [{ symbol: 'VWRA.L', quoteType: 'ETF' }, { symbol: 'VWCE.DE', quoteType: 'ETF' }, { symbol: 'VWCE.MI', quoteType: 'ETF' }] };
  if (url.includes('/search?q=US0000000001')) return { quotes: [{ symbol: 'EXC', quoteType: 'EQUITY' }] };
  if (url.includes('/search?')) return { quotes: [] };
  if (url.includes('/chart/VWCE.DE')) return chart('VWCE.DE', 'EUR', [['2025-03-03', 100], ['2025-03-04', null as any], ['2025-03-05', 102], ['2025-03-10', 110]]);
  if (url.includes('/chart/EXC')) return chart('EXC', 'USD', [['2025-03-03', 20], ['2025-03-10', 30]]);
  if (url.includes('/chart/USDEUR%3DX')) return chart('USDEUR=X', 'EUR', [['2025-03-01', 0.9], ['2025-03-07', 0.8]]);
  throw new Error('unexpected ' + url);
};
const tx = (date: string, isin: string, ticker = ''): Tx => ({ date, type: 'buy', asset: '', ticker, isin, shares: 1, price: 1, amount: 1, fee: 0, tax: 0, id: '' });

(async () => {
  const L = [tx('2025-03-03', 'IE00BK5BQT80'), tx('2025-03-03', 'US0000000001'), tx('2025-03-04', 'XX0000000000')];
  const P = await refreshPrices(get, L, emptyPrices());
  eq('Xetra preferred', P.symbols['IE00BK5BQT80'], 'VWCE.DE');
  eq('unknown isin', P.symbols['XX0000000000'], '');
  eq('error lists unknown', /XX0000000000/.test(P.error || ''), true);
  eq('null closes dropped', P.series['VWCE.DE'].t, ['2025-03-03', '2025-03-05', '2025-03-10']);
  eq('price on a holiday = last close', eurPrice(P, 'IE00BK5BQT80', '2025-03-04'), 100);
  eq('price before first = null', eurPrice(P, 'IE00BK5BQT80', '2025-03-01'), null);
  eq('USD converted', eurPrice(P, 'US0000000001', '2025-03-10'), 30 * 0.8);
  eq('valueAt end', valueAt(P.series['VWCE.DE'], '2030-01-01'), 110);
  // second refresh the same day: only the unknown instrument is searched again
  calls.length = 0;
  const P2 = await refreshPrices(get, L, { ...P, series: { ...P.series, 'VWCE.DE': { ...P.series['VWCE.DE'], t: [...P.series['VWCE.DE'].t.slice(0, -1), new Date().toISOString().slice(0, 10)] } } });
  eq('no refetch when up to date', calls.some(c => c.includes('/chart/VWCE.DE')), false);
  eq('manual symbol wins', (await refreshPrices(get, [tx('2025-03-03', 'US0000000001')], emptyPrices(), parseManual('us0000000001 = VWCE.DE'))).symbols['US0000000001'], 'VWCE.DE');
  eq('merge keeps old days', mergeSeries({ symbol: 'A', currency: 'EUR', t: ['2025-01-01', '2025-01-02'], c: [1, 2] }, { symbol: 'A', currency: 'EUR', t: ['2025-01-02', '2025-01-03'], c: [5, 3] }).c, [1, 5, 3]);
  eq('parseManual', parseManual('IE00BFMXXD54 = VUAA.DE\nnonsense\nvwce=VWCE.MI'), { IE00BFMXXD54: 'VUAA.DE', VWCE: 'VWCE.MI' });
  if (fails) { console.log(fails + ' failed'); process.exit(1); } else console.log('all passed');
})();
