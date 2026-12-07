// Run from the repo root: npx esbuild test/invest_test.ts --bundle --platform=node --outfile=/tmp/invest_test.cjs && node /tmp/invest_test.cjs [export.csv]
import { readFileSync } from 'fs';
import { parseTradeRepublic, portfolio, dedupe, toSheetRows, parseType, type Tx } from '../src/invest';

let fails = 0;
const eq = (name: string, got: any, want: any) => {
  const ok = typeof want === 'number' ? Math.abs(got - want) < 1e-6 : JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log('FAIL', name, 'got', JSON.stringify(got), 'want', JSON.stringify(want)); } else console.log('ok  ', name);
};

const tr = parseTradeRepublic(readFileSync(process.cwd() + '/test/fixtures/tr-sample.csv', 'utf8'));
eq('rows', tr.rows, 14);
eq('investment rows', tr.tx.length, 10);
eq('types', tr.tx.map(t => t.type).join(','), 'buy,buy,buy,sell,int,buy,tax,tax,sell,div');
eq('skipped', tr.skipped, [{ kind: 'transfer', n: 2 }, { kind: 'migration', n: 2 }]);
eq('no unknown', tr.unknown, []);
eq('no counterparty kept', JSON.stringify(tr.tx).includes('XX00TEST') || JSON.stringify(tr.tx).includes('Someone'), false);

const P = portfolio(tr.tx);
const w = P.holdings.find(h => h.isin === 'IE00BK5BQT80')!;
const e = P.holdings.find(h => h.isin === 'US0000000001')!;
// All-World: 0.5 for 50, 1 for 100+1, 0.5 for 60+1 → 2 shares for 212; sell 1 → basis 106, proceeds 129 → +23; 1 share left at 106
eq('world shares', w.shares, 1);
eq('world cost', w.cost, 106);
eq('world realized', w.realized, 23);
eq('world open', w.open, true);
eq('example closed', e.open, false);
eq('example realized', e.realized, 2);       // 24-1 - 21
eq('example dividend net', e.income, 2.22);
eq('interest net', P.interest, 2.96);
eq('stamp duty net', P.cashTax, 0.3);
eq('fees', P.fees, 5);
eq('net in', P.netIn, 151 + 21 + 61 - 23 - 129);

// a sheet that already holds some rows: one with an ID, one older row without ID (amount incl. fee, ticker only)
const sheet: Tx[] = [
  { ...tr.tx[0] },
  { date: '2025-03-03', type: 'buy', asset: 'FTSE All-World USD (Acc)', ticker: 'VWCE', isin: '', shares: null, price: null, amount: 101, fee: 0, tax: 0, id: '' }
];
const d = dedupe(tr.tx, sheet);
eq('dedupe known', d.known.length, 2);
eq('dedupe fresh', d.fresh.length, tr.tx.length - 2);

const tsv = toSheetRows([tr.tx[1]], 'it', true, { IE00BK5BQT80: 'VWCE' });
eq('sheet row', tsv, '2025-03-01\t2025-03-03\tFTSE All-World USD (Acc)\tVWCE\t100\t1\tAcquisto\t1\t100\tIE00BK5BQT80\t\tt-003');
eq('types it/en', [parseType(''), parseType('Vendita'), parseType('Dividend'), parseType('Piano di accumulo'), parseType('boh')], ['buy', 'sell', 'div', 'buy', null]);

// optional: a real export passed on the command line (never committed)
if (process.argv[2]) {
  const r = parseTradeRepublic(readFileSync(process.argv[2], 'utf8'));
  const p = portfolio(r.tx);
  console.log('real export:', r.rows, 'rows,', r.tx.length, 'investment rows, skipped', r.skipped, 'unknown', r.unknown);
  p.holdings.forEach(h => console.log(' ', h.isin, h.asset, 'shares', h.shares?.toFixed(6), 'cost', h.cost, 'avg', h.avg?.toFixed(2), 'realized', h.realized, h.open ? 'open' : 'closed'));
  console.log('  interest', p.interest, 'cashTax', p.cashTax, 'fees', p.fees, 'netIn', p.netIn);
}
if (fails) { console.log(fails + ' failed'); process.exit(1); } else console.log('all passed');

// saved import replaces hand-typed sheet rows of the same period, keeps the others
{
  const { withImported, mergeImported } = require('../src/invest');
  const sheetRows: Tx[] = [
    { date: '2025-03-03', type: 'buy', asset: 'Example', ticker: 'EXC', isin: '', shares: null, price: null, amount: 21, fee: 0, tax: 0, id: '' },
    { date: '2024-12-01', type: 'buy', asset: 'Old fund', ticker: 'OLD', isin: '', shares: 1, price: 10, amount: 10, fee: 0, tax: 0, id: '' }
  ];
  const imp = mergeImported(null, tr, {});
  const merged = withImported(sheetRows, imp);
  eq('import replaces in-range sheet rows', merged.filter((x: Tx) => x.ticker === 'EXC').length, 0);
  eq('import keeps out-of-range rows', merged.filter((x: Tx) => x.ticker === 'OLD').length, 1);
  eq('import adds all its rows', merged.length, tr.tx.length + 1);
  eq('re-import is idempotent', mergeImported(imp, tr, {}).tx.length, imp.tx.length);
  const p2 = portfolio(merged);
  eq('closed after import', p2.holdings.find(h => h.isin === 'US0000000001')!.open, false);
  if (fails) { console.log(fails + ' failed'); process.exit(1); } else console.log('merge checks passed');
}
