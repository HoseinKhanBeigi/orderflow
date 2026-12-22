/**
 * Closed Binance candles with taker-buy quote volume, for the offline state scan.
 * Falls back to data.binance.vision when the API returns 451.
 */

import { inflateRawSync } from 'node:zlib';
import type { EntryBar } from './engine.js';

const INTERVAL_MIN: Record<string, number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '4h': 240,
};

export function entryIntervalOk(interval: string): boolean {
  return interval in INTERVAL_MIN;
}

function barFromKline(k: unknown[]): EntryBar | null {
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

async function fetchJson(url: string): Promise<unknown[][]> {
  const r = await fetch(url, { headers: { 'User-Agent': 'orderflow-entry-window/1.0' } });
  if (!r.ok) throw new Error(`binance ${r.status}`);
  return (await r.json()) as unknown[][];
}

async function fetchBinanceBars(symbol: string, interval: string, market: 'spot' | 'perp', need: number): Promise<EntryBar[]> {
  const base = market === 'spot' ? 'https://api.binance.com/api/v3/klines' : 'https://fapi.binance.com/fapi/v1/klines';
  const step = INTERVAL_MIN[interval]! * 60_000;
  const now = Date.now();
  let start = now - need * step * 2;
  const out: EntryBar[] = [];
  while (start < now && out.length < need + 5) {
    const rows = await fetchJson(`${base}?symbol=${symbol}&interval=${interval}&limit=1000&startTime=${start}`);
    if (!rows.length) break;
    for (const row of rows) {
      const bar = barFromKline(row);
      if (bar) out.push(bar);
    }
    start = Number(rows[rows.length - 1]![0]) + step;
  }
  return out.slice(-need);
}

function unzipSingleCsv(buf: Buffer): string {
  if (buf.readUInt32LE(0) !== 0x04034b50) throw new Error('not a zip archive');
  const method = buf.readUInt16LE(8);
  const nameLen = buf.readUInt16LE(26);
  const extraLen = buf.readUInt16LE(28);
  const body = buf.subarray(30 + nameLen + extraLen);
  if (method === 0) return body.toString('utf8');
  if (method !== 8) throw new Error(`unsupported zip compression method ${method}`);
  return inflateRawSync(body).toString('utf8');
}

async function fetchVisionBars(symbol: string, interval: string, market: 'spot' | 'perp', need: number): Promise<EntryBar[]> {
  const segment = market === 'spot' ? 'spot' : 'futures/um';
  const days = Math.max(3, Math.ceil((need * INTERVAL_MIN[interval]!) / (60 * 24)) + 2);
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const out: EntryBar[] = [];
  for (let i = days; i >= 1; i--) {
    const day = new Date(today.getTime() - i * 86_400_000).toISOString().slice(0, 10);
    const url = `https://data.binance.vision/data/${segment}/daily/klines/${symbol}/${interval}/${symbol}-${interval}-${day}.zip`;
    const res = await fetch(url, { headers: { 'User-Agent': 'orderflow-entry-window/1.0' } });
    if (res.status === 404) continue;
    if (!res.ok) throw new Error(`vision ${res.status} ${day}`);
    const csv = unzipSingleCsv(Buffer.from(await res.arrayBuffer()));
    for (const line of csv.split('\n')) {
      if (!line || line.startsWith('open_time')) continue;
      const cols = line.trim().split(',');
      if (cols.length < 11) continue;
      const bar = barFromKline(cols);
      if (bar) out.push(bar);
    }
  }
  return out.slice(-need);
}

export async function fetchEntryBars(
  symbol: string,
  interval: string,
  market: 'spot' | 'perp',
  need: number,
): Promise<{ bars: EntryBar[]; source: string }> {
  if (!entryIntervalOk(interval)) throw new Error(`unsupported interval ${interval}`);
  try {
    return { bars: await fetchBinanceBars(symbol, interval, market, need), source: `Binance ${market} klines` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/binance 451/.test(msg)) throw err;
    return { bars: await fetchVisionBars(symbol, interval, market, need), source: `Binance Vision ${market} klines` };
  }
}
