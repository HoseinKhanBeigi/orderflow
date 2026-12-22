/**
 * Apply BUY/SELL 1–8 to a chosen window of closed candles.
 * The chart is not involved. Each candle still reads the 6 candles before it.
 */

import { annotateDeltaProgress } from '../footprint/delta-progress.js';
import {
  ENTRY_DETAIL,
  ENTRY_LITTLE_PROG,
  ENTRY_PRIOR_BARS,
  barEntryRead,
  decideEntry,
  entryMarks,
  type EntryBar,
  type EntryMark,
  type EntrySide,
  type EntryState,
} from './engine.js';

export interface EntryWindowHit {
  time: number;
  side: EntrySide;
  state: EntryState;
  text: string;
  detail: string;
  marked: boolean;
}

export interface EntryWindowScan {
  window: number;
  bars: number;
  from: number | null;
  to: number | null;
  hits: EntryWindowHit[];
  marks: EntryMark[];
}

export function scanEntryWindow(bars: EntryBar[], windowSize = 25): EntryWindowScan {
  const window = Math.max(1, Math.floor(windowSize));
  if (!bars.length) {
    return { window, bars: 0, from: null, to: null, hits: [], marks: [] };
  }
  const progress = annotateDeltaProgress(bars);
  const marksByTime = entryMarks(bars, null, progress);
  const start = Math.max(0, bars.length - window);
  const reads = bars.map((_, index) => barEntryRead(bars, index, progress));
  const hits: EntryWindowHit[] = [];
  let openSide: EntrySide | null = null;
  let openState: EntryState | null = null;

  for (let index = ENTRY_PRIOR_BARS; index < bars.length; index++) {
    const cur = reads[index]!;
    const prev = reads[index - 1]!;
    const history = reads.slice(0, index);
    const signal = decideEntry(cur, prev, history, openSide ? { side: openSide } : null);
    const stalled = cur.absProg != null && cur.absProg <= ENTRY_LITTLE_PROG
      && ((openSide === 'sell' && cur.downside === 'SELLERS_WIN') || (openSide === 'buy' && cur.upside === 'BUYERS_WIN'));
    if (!signal) {
      if (stalled || (openSide === 'sell' && cur.upside === 'BUYERS_WIN') || (openSide === 'buy' && cur.downside === 'SELLERS_WIN')) {
        openSide = null;
        openState = null;
      }
      continue;
    }
    const time = bars[index]!.time;
    if (index >= start) {
      hits.push({
        time,
        side: signal.side,
        state: signal.state,
        text: `${signal.side === 'buy' ? 'BUY' : 'SELL'} ${signal.state}`,
        detail: ENTRY_DETAIL[signal.state],
        marked: marksByTime.has(time),
      });
    }
    openSide = signal.side;
    openState = signal.state;
  }

  const from = bars[start]?.time ?? null;
  const to = bars[bars.length - 1]?.time ?? null;
  const marks = [...marksByTime.values()].filter((mark) => from != null && mark.time >= from);
  return { window, bars: bars.length, from, to, hits, marks };
}
