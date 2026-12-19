/**
 * Scan closed candles for a trend effort that failed to follow.
 *
 *   pnpm tsx scripts/trend-cant-follow.ts
 *   pnpm tsx scripts/trend-cant-follow.ts --symbols BTCUSDT,ETHUSDT --interval 15m --days 30
 *
 * Rule:
 * - Prior 6 closes drifted down or up by at least 0.25%.
 * - This candle's delta is that trend side.
 * - Effort failed: PROG went against that delta.
 *
 * The tally after each mark is what the next candle did. It is a record, not a forecast.
 *
 * Bars come from Binance klines when the API is reachable. If Binance returns 451,
 * the script reads the same taker-buy split from data.binance.vision daily files.
 */
import { inflateRawSync } from 'node:zlib';
import { trendCantFollowMarks, type TrendCantFollowBar, type TrendCantFollowMark } from '../src/effort-fail/index.js';

const INTERVAL_MIN: Record<string, number> = { '1m': 1, '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 };

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const interval = arg('interval', '15m');
const days = Number(arg('days', '30'));
const market = arg('market', 'perp') === 'spot' ? 'spot' : 'perp';
const printLimit = Number(arg('print', '20'));
const symbols = arg('symbols', 'BTCUSDT')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);

if (!INTERVAL_MIN[interval]) throw new Error(`unsupported interval ${interval}`);

async function fetchJson(url: string, symbol: string): Promise<unknown[][]> {
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url);
      if (r.status >= 400 && r.status < 500) {
        throw Object.assign(new Error(`binance ${r.status} ${await r.text()}`), { fatal: true });
      }
      if (!r.ok) throw new Error(`binance ${r.status}`);
      return (await r.json()) as unknown[][];
    } catch (err) {
      if ((err as { fatal?: boolean }).fatal) throw new Error(`${symbol}: ${(err as Error).message}`);
      lastErr = err;
      await new Promise((res) => setTimeout(res, 500 * 2 ** attempt));
    }
  }
  throw new Error(`${symbol}: ${(lastErr as Error)?.message ?? 'fetch failed'}`);
}

function barFromKline(k: unknown[]): TrendCantFollowBar | null {
  const closeTime = Number(k[6]);
  if (closeTime >= Date.now()) return null;
  const quote = Number(k[7]);
  const takerBuy = Number(k[10]);
  const open = Number(k[1]);
  const high = Number(k[2]);
  const low = Number(k[3]);
  const close = Number(k[4]);
  if (![open, high, low, close, quote, takerBuy].every((n) => Number.isFinite(n))) return null;
  return {
    time: Number(k[0]) / 1000,
    open,
    high,
    low,
    close,
    totalBuy: takerBuy,
    totalSell: Math.max(0, quote - takerBuy),
  };
}

async function fetchBinanceBars(symbol: string): Promise<TrendCantFollowBar[]> {
  const base = market === 'spot' ? 'https://api.binance.com/api/v3/klines' : 'https://fapi.binance.com/fapi/v1/klines';
  const limit = market === 'spot' ? 1000 : 1500;
  const stepMs = INTERVAL_MIN[interval]! * 60_000;
  const now = Date.now();
  let start = now - days * 86_400_000;
  const out: TrendCantFollowBar[] = [];
  while (start < now) {
    const url = `${base}?symbol=${symbol}&interval=${interval}&limit=${limit}&startTime=${start}`;
    const rows = await fetchJson(url, symbol);
    if (!rows.length) break;
    for (const k of rows) {
      const bar = barFromKline(k);
      if (bar) out.push(bar);
    }
    start = Number(rows[rows.length - 1]![0]) + stepMs;
  }
  return out;
}

function unzipSingleCsv(buf: Buffer): string {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip archive');
  const method = buf.readUInt16LE(8);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const start = 30 + nameLen + extraLen;
  const body = buf.subarray(start);
  if (method === 0) return body.toString('utf8');
  if (method !== 8) throw new Error(`unsupported zip compression method ${method}`);
  return inflateRawSync(body).toString('utf8');
}

function utcDays(count: number): string[] {
  const out: string[] = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = 1; i <= count; i++) {
    const d = new Date(today.getTime() - i * 86_400_000);
    out.push(d.toISOString().slice(0, 10));
  }
  return out.reverse();
}

async function fetchVisionBars(symbol: string): Promise<TrendCantFollowBar[]> {
  const segment = market === 'spot' ? 'spot' : 'futures/um';
  const out: TrendCantFollowBar[] = [];
  for (const day of utcDays(days)) {
    const url = `https://data.binance.vision/data/${segment}/daily/klines/${symbol}/${interval}/${symbol}-${interval}-${day}.zip`;
    const res = await fetch(url, { headers: { 'User-Agent': 'orderflow-trend-cant-follow/1.0' } });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`${symbol}: vision ${res.status} ${day}`);
    const csv = unzipSingleCsv(Buffer.from(await res.arrayBuffer()));
    for (const line of csv.split('\n')) {
      if (!line || line.startsWith('open_time')) continue;
      const cols = line.trim().split(',');
      if (cols.length < 11) continue;
      const bar = barFromKline(cols);
      if (bar) out.push(bar);
    }
  }
  return out;
}

async function fetchBars(symbol: string): Promise<{ bars: TrendCantFollowBar[]; source: string }> {
  try {
    return { bars: await fetchBinanceBars(symbol), source: `Binance ${market} klines` };
  } catch (err) {
    const msg = (err as Error).message;
    if (!/binance 451/.test(msg)) throw err;
    console.error(`${symbol}: Binance API blocked, reading data.binance.vision`);
    return { bars: await fetchVisionBars(symbol), source: `Binance Vision ${market} klines` };
  }
}

function fmtTime(time: number): string {
  return new Date(time * 1000).toISOString().slice(0, 16).replace('T', ' ');
}

function fmtDelta(delta: number | null): string {
  if (delta == null || !Number.isFinite(delta)) return 'Δ —';
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
  const abs = Math.abs(delta);
  const text = abs >= 1000 ? `${(abs / 1000).toFixed(0)}K` : abs.toFixed(0);
  return `Δ ${sign}${text}`;
}

function fmtProg(prog: number | null): string {
  if (prog == null || !Number.isFinite(prog)) return 'PROG —';
  const sign = prog < 0 ? '−' : '';
  return `PROG ${sign}${Math.abs(prog).toFixed(2)} ATR`;
}

function fmtPct(change: number | null): string {
  if (change == null || !Number.isFinite(change)) return 'vs —';
  const pct = change * 100;
  return `vs ${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%`;
}

function nextMove(bars: TrendCantFollowBar[], mark: TrendCantFollowMark): 'UP' | 'DOWN' | 'FLAT' | null {
  const next = bars[mark.index + 1];
  const cur = bars[mark.index];
  if (!next || !cur || !(cur.close > 0)) return null;
  const change = (next.close - cur.close) / cur.close;
  if (change > 0.0005) return 'UP';
  if (change < -0.0005) return 'DOWN';
  return 'FLAT';
}

function printMark(symbol: string, mark: TrendCantFollowMark, next: string | null): void {
  const why = [
    mark.against ? 'effort against' : null,
    mark.closeFailed ? 'close did not continue' : null,
  ].filter(Boolean).join(', ');
  console.log(
    `${symbol}  ${fmtTime(mark.time)}  ${mark.text}  ${fmtDelta(mark.delta)}  ${fmtProg(mark.prog)}  ${fmtPct(mark.closeVsPrev)}  ${why}${next ? `  next ${next}` : ''}`,
  );
}

async function main(): Promise<void> {
  console.log(`Trend candle that can't follow, based on effort failed`);
  console.log(`Binance ${market}  ${interval}  last ${days}d`);
  console.log('SELL CAN\'T FOLLOW = downtrend, sell effort failed');
  console.log('BUY CAN\'T FOLLOW = uptrend, buy effort failed');
  console.log('');

  for (const symbol of symbols) {
    const { bars, source } = await fetchBars(symbol);
    const marks = trendCantFollowMarks(bars);
    const sell = marks.filter((m) => m.side === 'SELL');
    const buy = marks.filter((m) => m.side === 'BUY');
    const nextCounts = { sellUp: 0, sellDown: 0, sellFlat: 0, buyUp: 0, buyDown: 0, buyFlat: 0 };

    for (const mark of marks) {
      const move = nextMove(bars, mark);
      if (mark.side === 'SELL') {
        if (move === 'UP') nextCounts.sellUp += 1;
        else if (move === 'DOWN') nextCounts.sellDown += 1;
        else if (move === 'FLAT') nextCounts.sellFlat += 1;
      } else if (move === 'UP') nextCounts.buyUp += 1;
      else if (move === 'DOWN') nextCounts.buyDown += 1;
      else if (move === 'FLAT') nextCounts.buyFlat += 1;
    }

    console.log(`${symbol}: ${bars.length} bars from ${source}, ${marks.length} marks (${sell.length} sell, ${buy.length} buy)`);
    const shown = marks.slice(-printLimit);
    for (const mark of shown) printMark(symbol, mark, nextMove(bars, mark));
    if (marks.length > shown.length) console.log(`… ${marks.length - shown.length} earlier marks not printed`);

    const sellN = nextCounts.sellUp + nextCounts.sellDown + nextCounts.sellFlat;
    const buyN = nextCounts.buyUp + nextCounts.buyDown + nextCounts.buyFlat;
    if (sellN) {
      console.log(
        `After SELL CAN'T FOLLOW, next close: up ${nextCounts.sellUp}/${sellN}, down ${nextCounts.sellDown}/${sellN}, flat ${nextCounts.sellFlat}/${sellN}`,
      );
    }
    if (buyN) {
      console.log(
        `After BUY CAN'T FOLLOW, next close: up ${nextCounts.buyUp}/${buyN}, down ${nextCounts.buyDown}/${buyN}, flat ${nextCounts.buyFlat}/${buyN}`,
      );
    }
    console.log('');
  }
}

await main();
