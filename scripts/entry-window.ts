/**
 * Apply BUY/SELL 1–8 to a chosen window of closed candles.
 * Does not draw on the footprint chart.
 *
 *   npm run entry-window -- --symbols NEARUSDT --interval 15m --window 25
 */
import { fetchEntryBars } from '../src/entry-states/bars.js';
import { scanEntryWindow } from '../src/entry-states/window.js';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const interval = arg('interval', '15m');
const windowSize = Number(arg('window', '25'));
const market = arg('market', 'perp') === 'spot' ? 'spot' : 'perp';
const symbols = arg('symbols', 'NEARUSDT')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

function fmtTime(time: number): string {
  const d = new Date(time * 1000);
  const mo = d.getMonth() + 1;
  const day = d.getDate();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mo}/${day} ${hh}:${mm}`;
}

async function main(): Promise<void> {
  const need = Math.max(windowSize + 60, 80);
  console.log(`BUY/SELL 1–8 on the last ${windowSize} closed candles`);
  console.log('Chart marks stay off. Each candle still reads the 6 candles before it.');
  console.log('');
  for (const symbol of symbols) {
    const { bars, source } = await fetchEntryBars(symbol, interval, market, need);
    const scan = scanEntryWindow(bars, windowSize);
    console.log(`${symbol}  ${interval}  ${source}`);
    console.log(`Window: ${scan.from == null ? '—' : fmtTime(scan.from)} → ${scan.to == null ? '—' : fmtTime(scan.to)}  (${Math.min(windowSize, bars.length)} candles)`);
    if (!scan.hits.length) {
      console.log('No state in this window.');
    } else {
      for (const hit of scan.hits) {
        const flag = hit.marked ? 'mark' : 'same side';
        console.log(`${fmtTime(hit.time)}  ${hit.text}  ${hit.detail}  (${flag})`);
      }
    }
    console.log('');
  }
}

await main();
