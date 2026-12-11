import { priceToTick, tickSize } from '../footprint/tick-size.js';
import type { FootprintBar } from '../footprint/types.js';
import type { HsermBar, HsermBarInput, HsermLevel, HsermTrade } from './types.js';

function levelOf(item: HsermLevel | [number, number, number] | { price: number; buy: number; sell: number }): HsermLevel {
  if (Array.isArray(item)) return { price: item[0], buy: item[1], sell: item[2] };
  return { price: item.price, buy: item.buy, sell: item.sell };
}

export function fromFootprintBar(bar: FootprintBar): HsermBarInput {
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    totalBuy: bar.totalBuy,
    totalSell: bar.totalSell,
    levels: bar.levels,
    symbol: bar.symbol,
  };
}

export function normalizeBar(raw: HsermBarInput): HsermBar | null {
  if (raw.incomplete) return null;
  const time = Number(raw.time ?? raw.t);
  const open = Number(raw.open ?? raw.o);
  const high = Number(raw.high ?? raw.h);
  const low = Number(raw.low ?? raw.l);
  const close = Number(raw.close ?? raw.c);
  const totalBuy = Number(raw.totalBuy ?? raw.aggressiveBuy ?? raw.tb ?? 0);
  const totalSell = Number(raw.totalSell ?? raw.aggressiveSell ?? raw.ts ?? 0);
  if (![time, open, high, low, close, totalBuy, totalSell].every((n) => Number.isFinite(n))) return null;
  if (open <= 0 || high < low) return null;

  const source = raw.levels ?? raw.lv ?? [];
  const levels = source
    .map((item) => levelOf(item as HsermLevel | [number, number, number]))
    .filter((level) => Number.isFinite(level.price))
    .map((level) => ({
      price: priceToTick(level.price, tickSize(level.price)),
      buy: Number.isFinite(level.buy) ? Math.max(0, level.buy) : 0,
      sell: Number.isFinite(level.sell) ? Math.max(0, level.sell) : 0,
    }))
    .sort((a, b) => a.price - b.price);

  const trades: HsermTrade[] = (raw.trades ?? []).map((trade) => ({
    timestamp: trade.timestamp,
    price: trade.price,
    quoteValue: trade.quoteValue,
    side: String(trade.side).toUpperCase(),
  }));

  return {
    time,
    open,
    high,
    low,
    close,
    totalBuy: Math.max(0, totalBuy),
    totalSell: Math.max(0, totalSell),
    levels,
    trades,
    symbol: raw.symbol ?? '',
  };
}

/** Completed footprint history. Incomplete candles are ignored. */
export class FootprintData {
  readonly bars: HsermBar[] = [];

  constructor(inputs: Array<HsermBarInput | FootprintBar> = []) {
    for (const input of inputs) this.append(input as HsermBarInput);
  }

  static fromFootprintBars(bars: FootprintBar[]): FootprintData {
    return new FootprintData(bars.map(fromFootprintBar));
  }

  append(input: HsermBarInput | FootprintBar | HsermBar): boolean {
    const bar = normalizeBar(input as HsermBarInput);
    if (!bar) return false;
    this.bars.push(bar);
    return true;
  }

  get length(): number {
    return this.bars.length;
  }
}
