/* Trade Republic import: reads the CSV export on this device, finds the rows the sheet does not have yet and
   copies them, in the sheet's column order, for pasting at the bottom of "Investing Trades".
   Tally's Google access stays read-only, so it never writes to the sheet itself. */
import { App, Modal, Notice } from 'obsidian';
import { parseTradeRepublic, dedupe, tickerMap, toSheetRows, typeWord, CsvError, type Tx, type TrImport } from './invest';
import type { T } from './i18n';

export function pickCsv(onText: (text: string, name: string) => void) {
  const input = document.createElement('input');
  input.type = 'file'; input.accept = '.csv,text/csv,text/comma-separated-values';
  input.addEventListener('change', () => {
    const f = input.files?.[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => onText(String(rd.result || ''), f.name);
    rd.readAsText(f, 'utf-8');
  });
  input.click();
}

export class ImportModal extends Modal {
  private comma: boolean;
  constructor(app: App, private t: T, private lang: 'it' | 'en', private sheet: Tx[], private text: string, private fileName: string) {
    super(app);
    this.comma = lang === 'it';
  }

  onOpen() {
    const { contentEl, t } = this;
    this.modalEl.addClass('tally-import');
    this.titleEl.setText(t('imp.title'));
    let res: TrImport;
    try { res = parseTradeRepublic(this.text); } catch (e) {
      contentEl.createEl('p', { text: t(e instanceof CsvError && e.code === 'empty' ? 'imp.empty' : 'imp.format') });
      return;
    }
    const { fresh, known } = dedupe(res.tx, this.sheet);
    const tickers = tickerMap(this.sheet);
    const nSkip = res.skipped.reduce((s, x) => s + x.n, 0);

    const file = contentEl.createDiv({ cls: 'ti-file' });
    file.createDiv({ cls: 'ti-name', text: this.fileName });
    file.createDiv({ cls: 'ti-meta', text: t('imp.meta', { n: res.rows, a: res.from, b: res.to }) });

    const stats = contentEl.createDiv({ cls: 'ti-stats' });
    const stat = (n: number, l: string, cls = '') => { const d = stats.createDiv({ cls: 'ti-stat ' + cls }); d.createDiv({ cls: 'ti-n', text: String(n) }); d.createDiv({ text: l }); };
    stat(fresh.length, t('imp.fresh'), 'ti-hl');
    stat(known.length, t('imp.known'));
    stat(nSkip, t('imp.skipped'));
    if (res.unknown.length) contentEl.createEl('p', { cls: 'ti-warn', text: t('imp.unknown', { l: res.unknown.join(', ') }) });

    if (fresh.length) {
      contentEl.createEl('h3', { text: t('imp.newRows') });
      const box = contentEl.createDiv({ cls: 'ti-tbl' });
      const tb = box.createEl('table');
      const hr = tb.createEl('thead').createEl('tr');
      [t('col.date'), t('col.type'), t('col.holding'), 'ISIN', t('col.shares'), t('col.amount'), t('col.fee')].forEach((h, i) => hr.createEl('th', { text: h, cls: i >= 4 ? 'n' : '' }));
      const body = tb.createEl('tbody');
      const nf = (x: number | null, d: number) => x == null ? '–' : new Intl.NumberFormat(this.lang === 'it' ? 'it-IT' : 'en-GB', { maximumFractionDigits: d }).format(x);
      fresh.slice().reverse().slice(0, 200).forEach(x => {
        const r = body.createEl('tr');
        [x.date, typeWord(x.type, this.lang), x.ticker || tickers[x.isin] || x.asset || t('tx.cash'), x.isin || '–', nf(x.shares, 6), nf(x.amount, 2), x.fee ? nf(x.fee, 2) : '–']
          .forEach((c, i) => r.createEl('td', { text: c, cls: i >= 4 ? 'n' : '' }));
      });
      if (fresh.length > 200) box.createEl('p', { cls: 'ti-meta', text: t('imp.more', { n: fresh.length - 200 }) });
    } else {
      contentEl.createEl('p', { text: t('imp.none') });
    }

    const opt = contentEl.createDiv({ cls: 'ti-opt' });
    const lab = opt.createEl('label');
    const cb = lab.createEl('input', { type: 'checkbox' }); cb.checked = this.comma;
    lab.appendText(' ' + t('imp.comma'));
    cb.addEventListener('change', () => { this.comma = cb.checked; });
    contentEl.createEl('p', { cls: 'ti-meta', text: t('imp.howto') });

    const bar = contentEl.createDiv({ cls: 'ti-bar' });
    const copy = async (rows: Tx[]) => {
      const tsv = toSheetRows(rows, this.lang, this.comma, tickers);
      try { await navigator.clipboard.writeText(tsv); new Notice(t('imp.copied', { n: rows.length })); this.close(); }
      catch { new Notice(t('imp.copyFail')); }
    };
    const all = bar.createEl('button', { text: t('imp.copyAll', { n: res.tx.length }) });
    all.title = t('imp.copyAllTip');
    all.addEventListener('click', () => { void copy(res.tx); });
    const cancel = bar.createEl('button', { text: t('imp.cancel') });
    cancel.addEventListener('click', () => this.close());
    if (fresh.length) {
      const go = bar.createEl('button', { text: t('imp.copy', { n: fresh.length }), cls: 'mod-cta' });
      go.addEventListener('click', () => { void copy(fresh); });
    }
  }

  onClose() { this.contentEl.empty(); }
}
