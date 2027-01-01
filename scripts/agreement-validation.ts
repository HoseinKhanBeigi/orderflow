/**
 * §9 historical validation of agreement migration on real tick footprints.
 *
 * Rebuilds 1-minute footprints from Binance's public aggTrades archives
 * (https://data.binance.vision, no key), rolls them up, runs the agreement
 * tracker over completed candles and writes reports/agreement-validation.md.
 *
 *   npm run agreement-validation -- --symbol BTCUSDT --days 30 --tf 15 --box 50
 *
 * 1-minute bars are cached per day in data/cache/ so reruns need no download.
 * Nothing is written when there is no data.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createGunzip, createInflateRaw, gzipSync } from 'node:zlib';
import { FootprintAggregator } from '../src/footprint/aggregator.js';
import { AgreementTracker, resolveAgreementConfig, type AgreementBar } from '../src/footprint/agreement-migration.js';
import { defaultSignals, validateAgreement, type OutcomeStats, type SignalResult } from '../src/footprint/agreement-validation.js';
import { rollup } from '../src/footprint/rollup.js';
import type { FootprintBar } from '../src/footprint/types.js';
import { classifyTrade } from '../src/flow/trade-classifier.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(flag: string, fallback: string): string {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const symbol = arg('--symbol', 'BTCUSDT').toUpperCase();
const days = Math.max(1, Math.min(120, Number(arg('--days', '30'))));
const tf = Math.max(1, Number(arg('--tf', '15')));
const boxArg = arg('--box', '');
const split = Number(arg('--split', '0.6'));
const concurrency = Math.max(1, Math.min(6, Number(arg('--concurrency', '3'))));
const out = arg('--out', join(root, 'reports', 'agreement-validation.md'));
const cacheDir = join(root, 'data', 'cache', 'footprint-1m', symbol);

function utcDays(count: number): string[] {
  const res: string[] = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = 1; i <= count; i++) res.push(new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10));
  return res.reverse();
}

function unzipSingleEntry(buf: Buffer): Readable {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip archive');
  const method = buf.readUInt16LE(8);
  const start = 30 + buf.readUInt16LE(26) + buf.readUInt16LE(28);
  const body = Readable.from([buf.subarray(start)]);
  if (method === 0) return body;
  if (method !== 8) throw new Error(`unsupported zip method ${method}`);
  return body.pipe(createInflateRaw());
}

async function download(url: string): Promise<Buffer | null> {
  let last = '';
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'orderflow-validation/1.0' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      last = e instanceof Error ? e.message : String(e);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  throw new Error(`download failed: ${last}`);
}

async function dayBars(day: string): Promise<FootprintBar[] | null> {
  const file = join(cacheDir, `${day}.json.gz`);
  if (existsSync(file)) {
    const chunks: Buffer[] = [];
    for await (const c of Readable.from([readFileSync(file)]).pipe(createGunzip())) chunks.push(c as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as FootprintBar[];
  }
  const url = `https://data.binance.vision/data/futures/um/daily/aggTrades/${symbol}/${symbol}-aggTrades-${day}.zip`;
  const buf = await download(url);
  if (!buf) return null;
  const agg = new FootprintAggregator({ market: 'perp' });
  let lastTs = 0;
  for await (const line of createInterface({ input: unzipSingleEntry(buf), crlfDelay: Infinity })) {
    if (!line || line.startsWith('agg_trade_id')) continue;
    const cols = line.split(',');
    if (cols.length < 7) continue;
    const price = Number(cols[1]);
    const quantity = Number(cols[2]);
    const raw = Number(cols[5]);
    if (!Number.isFinite(price) || !Number.isFinite(quantity) || !Number.isFinite(raw)) continue;
    const timestamp = raw > 1e14 ? Math.floor(raw / 1000) : raw;
    lastTs = timestamp;
    agg.ingest(classifyTrade({ symbol, marketType: 'perp', timestamp, price, quantity, isBuyerMaker: cols[6] === 'true' || cols[6] === 'True' }), 'binance');
  }
  agg.closeStale(lastTs + 60_000);
  const bars = agg.drainClosed();
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(file, gzipSync(JSON.stringify(bars)));
  return bars;
}

/** Merge tick levels onto a fixed box grid, as the chart does with its display bucket. */
function toBoxes(bar: FootprintBar, box: number): AgreementBar {
  const m = new Map<number, { price: number; buy: number; sell: number }>();
  for (const l of bar.levels) {
    const p = Number((Math.round(l.price / box) * box).toFixed(8));
    const e = m.get(p) ?? { price: p, buy: 0, sell: 0 };
    e.buy += l.buy;
    e.sell += l.sell;
    m.set(p, e);
  }
  return { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, levels: [...m.values()].sort((a, b) => a.price - b.price) };
}

const pct = (x: number | null, d = 1) => (x == null ? '—' : `${(x * 100).toFixed(d)}%`);
const num = (x: number | null, d = 3) => (x == null ? '—' : x.toFixed(d));
const ci = (c: [number, number] | null, f: (x: number) => string) => (c ? `${f(c[0])} … ${f(c[1])}` : '—');
const signed = (x: number | null, d = 1, unit = '') => (x == null ? '—' : `${x >= 0 ? '+' : ''}${x.toFixed(d)}${unit}`);

function statCells(s: OutcomeStats): string {
  return `${s.n} | ${s.nEffective} | ${pct(s.hitRate)} | ${ci(s.hitRateCI, (x) => pct(x, 0))} | ${num(s.meanReturn)} | ${ci(s.meanReturnCI, (x) => num(x, 2))} | ${num(s.medianReturn)}`;
}

async function main() {
  const list = utcDays(days);
  const all: FootprintBar[] = [];
  let missing = 0;
  for (let i = 0; i < list.length; i += concurrency) {
    const chunk = list.slice(i, i + concurrency);
    const got = await Promise.all(chunk.map((d) => dayBars(d)));
    got.forEach((b, k) => {
      if (!b) missing++;
      else all.push(...b);
      process.stdout.write(`  ${chunk[k]} ${b ? `${b.length} bars` : 'missing'}\n`);
    });
  }
  if (!all.length) {
    console.error('No footprint data downloaded; no report written.');
    process.exit(1);
  }
  all.sort((a, b) => a.time - b.time);
  const bars = rollup(all, tf);
  const mid = bars[Math.floor(bars.length / 2)]!.close;
  const tick = mid >= 10_000 ? 10 : mid >= 1_000 ? 1 : mid >= 100 ? 0.5 : mid >= 10 ? 0.1 : 0.01;
  const box = boxArg ? Number(boxArg) : tick * 5;
  const cfg = resolveAgreementConfig({ disagreement: { boxSize: box, tickSize: tick } });
  const rows = new AgreementTracker(cfg).update(bars.map((b) => toBoxes(b, box)));
  const signals = defaultSignals(cfg.disagreementLimit);
  const rep = validateAgreement(rows, { signals, inSampleFraction: split });

  const fmtT = (t: number) => new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ');
  const inA = rows[rep.split.inSample[0]]!;
  const inB = rows[rep.split.inSample[1] - 1]!;
  const ooA = rows[rep.split.outOfSample[0]]!;
  const ooB = rows[rep.split.outOfSample[1] - 1]!;

  const L: string[] = [];
  L.push(`# Agreement migration — historical validation (${symbol}, ${tf}m)`);
  L.push('');
  L.push(`Generated by \`npm run agreement-validation -- --symbol ${symbol} --days ${days} --tf ${tf} --box ${box}\`. Every number below was computed from the data listed here; none was typed in.`);
  L.push('');
  L.push('## Data');
  L.push('');
  L.push(`- Source: Binance USDⓈ-M futures daily aggTrades archives (data.binance.vision), every trade, aggressor from the maker flag.`);
  L.push(`- Days requested: ${days} (${list[0]} … ${list[list.length - 1]}), missing archives: ${missing}.`);
  L.push(`- 1-minute footprints: ${all.length}; ${tf}-minute candles: ${bars.length}; candles with ATR(t−1): ${rep.usable}.`);
  L.push(`- Tick ${tick}, box ${box} (tick levels merged onto a fixed ${box} grid).`);
  L.push(`- In-sample: ${fmtT(inA.time)} … ${fmtT(inB.time)} (${rep.split.inSample[1] - rep.split.inSample[0]} candles). Out-of-sample: ${fmtT(ooA.time)} … ${fmtT(ooB.time)} (${rep.split.outOfSample[1] - rep.split.outOfSample[0]} candles). Chronological, no shuffling; an event's outcome must fall inside its own segment.`);
  L.push('');
  L.push('## Method');
  L.push('');
  L.push('- FutureResponse(t, h) = (Close(t+h) − Close(t)) / ATR(t−1); ATR(t−1) = mean true range of the 14 candles before t (needs ≥ 5).');
  L.push('- Signals are read at the close of completed candle t from candles ≤ t only. Short signals are scored on −FR, so a hit is always "price moved the signal\'s way".');
  L.push('- Hit rate excludes zero moves. Mean / median are direction-adjusted FR in ATR.');
  L.push('- Overlap: outcomes at horizon h starting less than h candles apart share price path, so intervals use n_eff = events at least h candles apart (greedy). Hit-rate CI is Wilson 95% on n_eff; mean CI is ±1.96·sd/√n_eff.');
  L.push('- Baselines (same segment, same direction): unconditional; last candle close-to-close sign; candle delta sign; agreement balance sign; the migration-only signal for the combined signals; matched price-only = for each signal event, the outcome of all candles in the same recent-return (3 candles, in ATR) × volatility (ATR/price) tercile bucket, cut points fitted on in-sample only.');
  L.push('- Lift = signal − baseline (hit rate in percentage points, mean in ATR).');
  L.push('');

  const bySignal = new Map<string, SignalResult[]>();
  for (const r of rep.results) (bySignal.get(r.id) ?? bySignal.set(r.id, []).get(r.id)!).push(r);

  L.push('## Out-of-sample summary');
  L.push('');
  L.push('| Signal | h | n | n_eff | hit | hit 95% CI | mean ATR | vs unconditional | vs matched price | vs candle Δ |');
  L.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const [id, rs] of bySignal) {
    for (const r of rs.filter((x) => x.segment === 'out-of-sample')) {
      const b = (k: string) => r.baselines.find((x) => x.id === k)?.hitRateLift ?? null;
      L.push(`| ${id} | ${r.horizon} | ${r.signal.n} | ${r.signal.nEffective} | ${pct(r.signal.hitRate)} | ${ci(r.signal.hitRateCI, (x) => pct(x, 0))} | ${num(r.signal.meanReturn)} | ${signed(b('UNCONDITIONAL'), 1, 'pp')} | ${signed(b('MATCHED_PRICE'), 1, 'pp')} | ${signed(b('CANDLE_DELTA'), 1, 'pp')} |`);
    }
  }
  L.push('');
  L.push('## Detail per signal');
  for (const [id, rs] of bySignal) {
    L.push('');
    L.push(`### ${id} — ${rs[0]!.label}`);
    for (const seg of ['in-sample', 'out-of-sample'] as const) {
      L.push('');
      L.push(`**${seg}**`);
      L.push('');
      L.push('| h | who | n | n_eff | hit | hit 95% CI | mean ATR | mean 95% CI | median ATR | hit lift | mean lift |');
      L.push('|---|---|---|---|---|---|---|---|---|---|---|');
      for (const r of rs.filter((x) => x.segment === seg)) {
        L.push(`| ${r.horizon} | **signal** | ${statCells(r.signal)} | | |`);
        for (const b of r.baselines) L.push(`| ${r.horizon} | ${b.label} | ${statCells(b.stats)} | ${signed(b.hitRateLift, 1, 'pp')} | ${signed(b.meanReturnLift, 3)} |`);
      }
    }
  }
  L.push('');
  L.push('## Reading this');
  L.push('');
  L.push('- A lift whose signal CI overlaps the baseline rate is not evidence of an effect. Small n (transitions, delayed resolutions) gives wide intervals.');
  L.push('- One symbol, one timeframe, one box size, one period. Parameters were not tuned on the out-of-sample segment, but they were also not tuned at all; results may differ on other markets, box sizes and regimes.');
  L.push('- No costs, slippage or execution are modelled; this measures price following, not a trading strategy.');
  L.push('');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, L.join('\n'));
  console.log(`\nWrote ${out} (${bars.length} candles, ${rep.results.length} result rows).`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
