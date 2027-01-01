import { StermEngine, transitionForecasts, spatialRatio, MEM } from './sterm.js?v=sterm-v1';
import { DisagreementTracker, analyzeDisagreementCandle, classifyDisagreementBoxes, resolveDisagreementConfig, DISAGREEMENT_PRESETS, disagreementPosition, DISAGREEMENT_POSITION_DEFAULTS } from './disagreement.js?v=dis-v2';
import { MarketContextTracker, contextPanel, resolveMarketContextConfig } from './market-context.js?v=ctx-v3';
import { AgreementTracker, agreementPanel, resolveAgreementConfig, CHART_TRANSITIONS, AGREEMENT_PATTERN_IDS, AGREEMENT_PATTERN_NAMES } from './agreement-migration.js?v=agree-v1';
const _noopEl = {
  textContent: '',
  innerHTML: '',
  className: '',
  style: {},
  value: '',
  hidden: false,
  disabled: false,
  classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
  prepend() {},
  appendChild() { return null; },
  remove() {},
  closest() { return null; },
  querySelector() { return null; },
  querySelectorAll() { return []; },
  addEventListener() {},
  get children() { return []; },
  get lastChild() { return null; },
  get dataset() { return {}; },
};
const $ = (id) => document.getElementById(id) || _noopEl;

const MAX_TAPE = 150;
const MAX_EVENTS = 80;
let eventCount = 0;

let selectedTf = '10s';
let selectedSymbol = 'AVAXUSDT';
let selectedExchange = 'all';
let dataMode = 'perp'; // perp | spot | compare
let imbalanceRatio = 3;
const SPOT_EXCHANGES = ['binance', 'bybit', 'okx', 'bitstamp'];
const summariesByMarket = { perp: {}, spot: {} };
const spotFlowBySymbol = {};
let lastSpotFlow = null;
const feedStatus = {
  perp: { connected: false, message: '' },
  spot: { connected: false, message: '' },
};

function footprintMarket() {
  return dataMode === 'perp' ? 'perp' : 'spot';
}

function isSpotView() {
  return dataMode !== 'perp';
}
let lastSummary = null;
const summaries = {};
const tapeBySymbol = {};
const eventsBySymbol = {};
let config = null;
const seenTradeIds = new Set();
const openTabs = []; // list of { symbol, label }

const STATE_META = {
  NO_SIGNAL: { title: 'Normal activity', help: 'Nothing unusually large or persistent in this window.' },
  LARGE_BUY_FLOW: { title: 'Heavy aggressive buying', help: 'Large buyers are hitting the ask. Check if price is actually rising (effective) or stalling (absorption).' },
  LARGE_SELL_FLOW: { title: 'Heavy aggressive selling', help: 'Large sellers are hitting the bid. Check price response.' },
  PERSISTENT_BUY_FLOW: { title: 'Sustained buying pressure', help: 'Aggressive buying continued over this window — not just one print.' },
  PERSISTENT_SELL_FLOW: { title: 'Sustained selling pressure', help: 'Aggressive selling continued over this window.' },
  BUY_BURST: { title: 'Buy burst', help: 'Many aggressive buys clustered in seconds — could be one order split into pieces.' },
  SELL_BURST: { title: 'Sell burst', help: 'Many aggressive sells clustered in seconds.' },
  BUYER_ABSORPTION: { title: 'Buyer absorption', help: 'Lots of aggressive buying but price barely rose. Passive sellers may be absorbing buyers.' },
  SELLER_ABSORPTION: { title: 'Seller absorption', help: 'Lots of aggressive selling but price barely fell. Passive buyers may be absorbing sellers.' },
  LIQUIDITY_VACUUM_UP: { title: 'Thin asks — price jumping', help: 'Buyers consuming limited ask liquidity; price moving up quickly.' },
  LIQUIDITY_VACUUM_DOWN: { title: 'Thin bids — price dropping', help: 'Sellers consuming limited bid liquidity; price moving down quickly.' },
  FLOW_EXHAUSTION_BUY: { title: 'Buy flow fading', help: 'Strong buying was happening but is now decelerating.' },
  FLOW_EXHAUSTION_SELL: { title: 'Sell flow fading', help: 'Strong selling was happening but is now decelerating.' },
};

const IMPACT_HELP = {
  LOW: 'Flow did not move price much — possible absorption',
  NORMAL: 'Typical price response for this asset',
  HIGH: 'Price moved more than usual for this flow',
  EXTREME: 'Unusually strong price reaction',
};

const TF_LABEL = {
  '10s': 'last 10 seconds',
  '30s': 'last 30 seconds',
  '1m': 'last 1 minute',
  '5m': 'last 5 minutes',
  '15m': 'last 15 minutes',
};


const EX_SHORT = { binance: 'BN', bybit: 'BY', okx: 'OKX', bitget: 'BG', hyperliquid: 'HL', dydx: 'DX', bitstamp: 'BS' };
const DEFAULT_EXCHANGES = ['binance', 'bybit', 'okx', 'bitget', 'hyperliquid', 'dydx', 'bitstamp'];

function fmtUsd(n) {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString(undefined, { hour12: false });
}

/** Footprint x-axis label: `M/D HH:mm` (local), date-only on daily. */
function fmtFpCandleLabel(sec, tfMinutes = chartTfMinutes) {
  const d = new Date(sec * 1000);
  const mo = d.getMonth() + 1;
  const day = d.getDate();
  if (tfMinutes >= 1440) return `${mo}/${day}`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mo}/${day} ${hh}:${mm}`;
}

function fmtPrice(p) {
  return p.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtTierUsd(n) {
  if (n >= 1e6) return `$${n / 1e6}M+`;
  if (n >= 1e3) return `$${n / 1e3}K+`;
  return `$${n}+`;
}

function stateClass(state) {
  if (!state || state === 'NO_SIGNAL') return '';
  if (state.includes('ABSORPTION')) return 'absorption';
  if (state.includes('BURST')) return 'burst';
  if (state.includes('BUY') || state.includes('UP')) return 'buy-flow';
  if (state.includes('SELL') || state.includes('DOWN')) return 'sell-flow';
  return '';
}

function decodeFlags(trade) {
  const badges = [];
  if (trade.tier) badges.push({ cls: 'tier', text: `T${trade.tier}`, tip: tierTip(trade.tier) });
  if (trade.relativeClass && trade.relativeClass !== 'NORMAL') {
    badges.push({ cls: 'rel', text: trade.relativeClass.replace('_', ' '), tip: relativeTip(trade.relativeClass) });
  }
  return badges;
}

function tierTip(t) {
  if (!config?.tiers) return '';
  const map = { 1: config.tiers.tier1, 2: config.tiers.tier2, 3: config.tiers.tier3, 4: config.tiers.tier4 };
  return `Single print ≥ ${fmtTierUsd(map[t] ?? 0)}`;
}

function relativeTip(cls) {
  const p = config?.relative;
  if (!p) return 'Unusually large vs recent trades on this symbol';
  if (cls === 'LARGE') return `Bigger than ~${p.large}% of recent prints`;
  if (cls === 'VERY_LARGE') return `Top ~${100 - p.veryLarge}% — bigger than ~${p.veryLarge}% of recent prints`;
  if (cls === 'EXTREME') return `Top ~${100 - p.extreme}% — extremely rare size for this symbol`;
  return '';
}

function renderTierLegend() {
  if (!config?.tiers) return;
  const t = config.tiers;
  $('tier-legend').innerHTML = [
    ['T1', t.tier1],
    ['T2', t.tier2],
    ['T3', t.tier3],
    ['T4', t.tier4],
  ]
    .map(([label, usd]) => `<li><strong>${label}</strong> ${fmtTierUsd(usd)} per print</li>`)
    .join('');
}

function coinStore(map, symbol) {
  if (!map[symbol]) map[symbol] = [];
  return map[symbol];
}

function tradeExchange(trade) {
  return trade.exchange || 'binance';
}

function coinIsEquity(symbol = selectedSymbol) {
  return config?.coins?.find((c) => c.symbol === symbol)?.venue === 'equity';
}

function activeExchanges() {
  if (isSpotView()) {
    const enabled = new Set(config?.spotExchanges ?? SPOT_EXCHANGES);
    return SPOT_EXCHANGES.filter((id) => enabled.has(id));
  }
  const ids = config?.exchanges?.length ? config.exchanges : DEFAULT_EXCHANGES;
  return coinIsEquity() ? ['binance'] : ids;
}

function tradeMarket(trade) {
  return trade?.market === 'spot' ? 'spot' : 'perp';
}

function tradeMatchesExchange(trade) {
  if (tradeMarket(trade) !== footprintMarket()) return false;
  if (coinIsEquity(trade.symbol)) return tradeExchange(trade) === 'binance';
  if (selectedExchange === 'all') return true;
  return tradeExchange(trade) === selectedExchange;
}

function klineExchange() {
  return selectedExchange === 'all' ? 'binance' : selectedExchange;
}

function addTapeRow(trade) {
  if (!trade.symbol) return;
  if (seenTradeIds.has(trade.id)) return;
  seenTradeIds.add(trade.id);
  if (seenTradeIds.size > MAX_TAPE * 8) seenTradeIds.clear();

  const list = coinStore(tapeBySymbol, trade.symbol);
  list.unshift(trade);
  if (list.length > MAX_TAPE) list.length = MAX_TAPE;

  if (trade.symbol === selectedSymbol && tradeMatchesExchange(trade)) appendTapeRow(trade);
}

function makeTapeRowEl(trade) {
  const div = document.createElement('div');
  div.className = `tape-row ${trade.side.toLowerCase()}`;
  div.dataset.id = trade.id;
  const sideLabel = trade.side === 'BUY' ? 'Aggressive BUY' : 'Aggressive SELL';
  const sideSub = trade.side === 'BUY' ? 'hit ask' : 'hit bid';
  const flags = decodeFlags(trade)
    .map((b) => `<span class="flag ${b.cls}" title="${b.tip}">${b.text}</span>`)
    .join('');
  const ex = tradeExchange(trade);
  const exLabel = EX_SHORT[ex] ?? ex;
  div.innerHTML =
    `<span class="time">${fmtTime(trade.timestamp)}</span>` +
    `<span class="ex-badge" title="${ex}">${exLabel}</span>` +
    `<span class="action"><span class="action-main side-${trade.side.toLowerCase()}">${sideLabel}</span><span class="action-sub">${sideSub}</span></span>` +
    `<span class="price">${fmtPrice(trade.price)}</span>` +
    `<span class="notional">${fmtUsd(trade.quoteValue)}</span>` +
    `<span class="flags">${flags || '<span class="flag dim">—</span>'}</span>`;
  return div;
}

function appendTapeRow(trade) {
  const container = $('tape');
  container.prepend(makeTapeRowEl(trade));
  while (container.children.length > MAX_TAPE) container.lastChild.remove();
  $('tape-count').textContent = `${container.children.length} shown`;
}

function renderTape() {
  const container = $('tape');
  container.innerHTML = '';
  const list = (tapeBySymbol[selectedSymbol] ?? []).filter(tradeMatchesExchange);
  for (const trade of list) container.appendChild(makeTapeRowEl(trade));
  $('tape-count').textContent = `${list.length} shown`;
}

const EVENT_ICONS = { burst: '⚡', alert: '⚠', large: '◆', state: '◉', absorption: '⊘', move: '◎', info: '·' };

function addEvent(opts) {
  if (!opts || !opts.symbol || opts.symbol === '*') return;
  if (opts.market && opts.market !== footprintMarket()) return;

  const item = {
    kind: opts.kind,
    title: opts.title,
    detail: opts.detail || '',
    cls: opts.cls || opts.kind,
    symbol: opts.symbol,
    time: Date.now(),
  };

  const list = coinStore(eventsBySymbol, item.symbol);
  list.unshift(item);
  if (list.length > MAX_EVENTS) list.length = MAX_EVENTS;

  if (item.symbol === selectedSymbol) appendEvent(item);
}

function makeEventEl(item) {
  const div = document.createElement('div');
  div.className = `event-card ${item.cls}`;
  div.innerHTML =
    `<div class="event-icon">${EVENT_ICONS[item.kind] ?? '·'}</div>` +
    `<div class="event-body">` +
      `<div class="event-top"><span class="event-kind">${item.kind.toUpperCase()}</span><span class="event-time">${fmtTime(item.time)}</span></div>` +
      `<div class="event-title">${item.title}</div>` +
      (item.detail ? `<div class="event-detail">${item.detail}</div>` : '') +
    `</div>`;
  return div;
}

function appendEvent(item) {
  const container = $('events');
  container.prepend(makeEventEl(item));
  while (container.children.length > MAX_EVENTS) container.lastChild.remove();
  $('events-count').textContent = `${container.children.length} events`;
}

function renderEvents() {
  const container = $('events');
  container.innerHTML = '';
  const list = eventsBySymbol[selectedSymbol] ?? [];
  for (const item of list) container.appendChild(makeEventEl(item));
  $('events-count').textContent = `${list.length} events`;
}

function clearMainPanels() {
  lastSummary = null;
  $('price').textContent = '—';
  $('price-change').textContent = '—';
  $('price-change').className = 'price-change';
  $('state-badge').textContent = 'NO_SIGNAL';
  $('state-badge').className = 'state-badge';
  $('state-title').textContent = 'Waiting for this coin…';
  $('state-help').textContent = 'Each coin has its own tape, events, and price. Nothing is mixed.';
  $('delta').textContent = '$0';
  $('delta').className = 'value';
  $('delta-pct').textContent = '—';
  $('score').textContent = '0';
  $('score').style.color = 'inherit';
  $('impact').textContent = '—';
  $('confidence').textContent = '—';
  $('buy-vol').textContent = '$0';
  $('sell-vol').textContent = '$0';
  $('buy-bar').style.width = '50%';
  $('sell-bar').style.width = '50%';
  $('compare-row').innerHTML = '';
  $('absorption-box').classList.add('hidden');
  if ($('battle-winner')) $('battle-winner').textContent = '—';
  if ($('battle-state')) $('battle-state').textContent = '—';
  if ($('battle-evidence')) $('battle-evidence').textContent = '';
  if ($('battle-agg-buy')) $('battle-agg-buy').textContent = '0';
  renderLiquidityResponse();
  if ($('battle-pas-sell')) $('battle-pas-sell').textContent = '0';
  if ($('battle-agg-sell')) $('battle-agg-sell').textContent = '0';
  if ($('battle-pas-buy')) $('battle-pas-buy').textContent = '0';
}

function syncExchangeTabs() {
  const enabled = new Set(activeExchanges());
  const equity = coinIsEquity();
  const spot = isSpotView();
  if (equity && selectedExchange !== 'binance') selectedExchange = 'binance';
  if (!equity && selectedExchange !== 'all' && !enabled.has(selectedExchange)) selectedExchange = 'all';
  document.querySelectorAll('#chart-ex-tabs [data-ex]').forEach((btn) => {
    const id = btn.dataset.ex;
    const allowed = id === 'all' ? !equity && enabled.size > 1 : enabled.has(id);
    btn.hidden = !allowed;
    btn.disabled = !allowed;
    btn.classList.toggle('active', id === selectedExchange);
  });
}

function applySymbolFilter() {
  document.querySelectorAll('.coin-chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.symbol === selectedSymbol);
  });
  lastSummary = summaries[selectedSymbol] ?? null;
  lastSpotFlow = spotFlowBySymbol[selectedSymbol] ?? null;
  if (isSpotView()) {
    updateSpotUi();
  } else if (lastSummary) {
    updateUi();
  } else {
    clearMainPanels();
  }
  syncExchangeTabs();
  renderTape();
  renderEvents();
  rebuildChart();
  seedFootprintKlines();
  subscribeFootprint();
  renderSpotCompare();
}

function chipHtml(c) {
  return `
    <button class="coin-chip ${c.symbol === selectedSymbol ? 'active' : ''}" data-symbol="${c.symbol}" type="button">
      <span class="coin-label">${c.label}</span>
      <span class="coin-delta" id="delta-${c.symbol}">—</span>
    </button>`;
}

let coinNavBound = false;
function renderCoinBar(assets) {
  const crypto = assets.filter((c) => c.venue !== 'equity');
  const stocks = assets.filter((c) => c.venue === 'equity');
  $('crypto-bar').innerHTML = crypto.map(chipHtml).join('');
  $('stock-bar').innerHTML = stocks.map(chipHtml).join('');

  if (!coinNavBound) {
    coinNavBound = true;
    document.querySelector('.asset-nav')?.addEventListener('click', (e) => {
      const chip = e.target.closest('.coin-chip');
      if (!chip) return;
      const sym = chip.dataset.symbol;
      openCoinBrowserTab(sym);
      chip.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  }
}

/**
 * Open another coin in a new Chrome tab at /btc, /eth, …
 * This tab stays on its own coin from the URL.
 */
function openCoinBrowserTab(symbol) {
  if (!symbol || !config?.coins?.some((c) => c.symbol === symbol)) return;
  const path = pathForSymbol(symbol);
  if (symbol === selectedSymbol && location.pathname === path) return;
  window.open(`${path}${location.search}`, '_blank', 'noopener,noreferrer');
}

function openTab(symbol, label, { fromRoute = false, newBrowserTab = true } = {}) {
  // From the UI: open a real browser tab for a different coin.
  if (!fromRoute && newBrowserTab && symbol !== selectedSymbol) {
    openCoinBrowserTab(symbol);
    return;
  }
  if (isSpotView() && config?.coins?.find((c) => c.symbol === symbol)?.venue === 'equity') {
    applyDataMode('perp');
  }
  if (!openTabs.find((t) => t.symbol === symbol)) {
    openTabs.push({ symbol, label });
  }
  selectedSymbol = symbol;
  liveLastPrice = 0;
  liveLastPriceAt = 0;
  renderOpenTabs();
  applySymbolFilter();
  if (!fromRoute) syncCoinRoute(true);
}

function closeTab(symbol) {
  const idx = openTabs.findIndex((t) => t.symbol === symbol);
  if (idx < 0) return;
  openTabs.splice(idx, 1);
  if (selectedSymbol === symbol) {
    // Closing the active coin tab — leave this browser tab on the same coin
    // (URL is the source of truth). Re-add the tab chip if emptied.
    if (!openTabs.length) {
      const coin = config?.coins?.find((c) => c.symbol === selectedSymbol) ?? config?.coins?.[0];
      if (coin) {
        openTabs.push({ symbol: coin.symbol, label: coin.label });
        selectedSymbol = coin.symbol;
      }
    } else {
      // Switch UI highlight only if user closed a non-route tab; keep URL coin.
      const routeCoin = findCoinBySlug(parseCoinRoute().slug);
      if (routeCoin) selectedSymbol = routeCoin.symbol;
      else selectedSymbol = openTabs[Math.min(idx, openTabs.length - 1)].symbol;
    }
  }
  renderOpenTabs();
  applySymbolFilter();
  syncCoinRoute(true);
}

function renderOpenTabs() {
  const container = $('open-tabs');
  if (!container) return;
  container.innerHTML = openTabs
    .map((t) => `
      <div class="open-tab ${t.symbol === selectedSymbol ? 'active' : ''}" data-symbol="${t.symbol}">
        <span class="open-tab-label">${t.label}</span>
        <span class="open-tab-delta" id="tab-delta-${t.symbol}">—</span>
        ${openTabs.length > 1 ? `<button class="open-tab-close" data-close="${t.symbol}" title="Close tab">×</button>` : ''}
      </div>`)
    .join('');

  container.onclick = (e) => {
    const closeBtn = e.target.closest('.open-tab-close');
    if (closeBtn) {
      e.stopPropagation();
      closeTab(closeBtn.dataset.close);
      return;
    }
    const tab = e.target.closest('.open-tab');
    if (tab) openCoinBrowserTab(tab.dataset.symbol);
  };
}
/** URL slug for a coin — /btc, /eth, /aapl */
function coinSlug(coin) {
  if (!coin) return '';
  return String(coin.label || String(coin.symbol).replace(/USDT$/i, '')).toLowerCase();
}

function pathForSymbol(symbol = selectedSymbol) {
  const coin = config?.coins?.find((c) => c.symbol === symbol);
  const slug = coinSlug(coin) || String(symbol).replace(/USDT$/i, '').toLowerCase();
  return dataMode === 'spot' ? `/spot/${slug}` : `/${slug}`;
}

function parseCoinRoute(pathname = location.pathname) {
  const parts = String(pathname || '/').split('/').filter(Boolean);
  if (parts.length === 1) return { mode: null, slug: parts[0].toLowerCase() };
  if (parts.length === 2 && (parts[0] === 'spot' || parts[0] === 'perp')) {
    return { mode: parts[0], slug: parts[1].toLowerCase() };
  }
  return { mode: null, slug: null };
}

function findCoinBySlug(slug) {
  if (!slug || !config?.coins?.length) return null;
  const s = String(slug).toLowerCase();
  return (
    config.coins.find((c) => coinSlug(c) === s) ||
    config.coins.find((c) => String(c.symbol).toLowerCase() === s) ||
    config.coins.find((c) => String(c.symbol).toLowerCase() === `${s}usdt`) ||
    null
  );
}

let syncingFromRoute = false;

function syncCoinRoute(replace = false) {
  if (syncingFromRoute || !selectedSymbol) return;
  const path = pathForSymbol(selectedSymbol);
  const coin = config?.coins?.find((c) => c.symbol === selectedSymbol);
  if (coin) document.title = `${coin.label} — Order Flow`;
  if (location.pathname === path) return;
  // Keep the address bar aligned with this tab's coin (no in-page coin hopping).
  const url = `${path}${location.search}${location.hash}`;
  history.replaceState({ symbol: selectedSymbol, mode: dataMode }, '', url);
}

function applyRouteFromLocation({ replace = false } = {}) {
  const route = parseCoinRoute();
  syncingFromRoute = true;
  try {
    if (route.mode === 'spot' || route.mode === 'perp') {
      applyDataMode(route.mode);
    }
    const coin = findCoinBySlug(route.slug);
    if (coin) {
      openTabs.length = 0;
      openTabs.push({ symbol: coin.symbol, label: coin.label });
      selectedSymbol = coin.symbol;
      liveLastPrice = 0;
      liveLastPriceAt = 0;
      renderOpenTabs();
      applySymbolFilter();
    }
  } finally {
    syncingFromRoute = false;
  }
  syncCoinRoute(true);
}

function setupCoinRouting() {
  // Browser back/forward: reload-style apply of the path coin in this tab.
  window.addEventListener('popstate', () => applyRouteFromLocation({ replace: true }));
}

function updateOverview(coins, market = 'perp') {
  if (market === 'spot' && !isSpotView()) return;
  if (market !== 'spot' && isSpotView()) return;
  for (const c of coins) {
    const el = $(`delta-${c.symbol}`);
    if (el) {
      el.textContent = fmtUsd(c.delta10s);
      el.className = `coin-delta ${c.delta10s > 0 ? 'pos' : c.delta10s < 0 ? 'neg' : ''}`;
    }
    const chip = document.querySelector(`.coin-chip[data-symbol="${c.symbol}"]`);
    if (chip) chip.classList.toggle('hot', c.state10s && c.state10s !== 'NO_SIGNAL');
    // Update open tab delta
    const tabEl = $(`tab-delta-${c.symbol}`);
    if (tabEl) {
      tabEl.textContent = fmtUsd(c.delta10s);
      tabEl.className = `open-tab-delta ${c.delta10s > 0 ? 'pos' : c.delta10s < 0 ? 'neg' : ''}`;
    }
  }
}

function windowData(summary, tf) {
  return summary?.windows?.[tf] ?? summary?.windows?.['10s'];
}

function tfShort(tf = chartTfMinutes) {
  if (tf >= 1440 && tf % 1440 === 0) return `${tf / 1440}D`;
  if (tf % 60 === 0) return `${tf / 60}h`;
  return `${tf}m`;
}

function updateUi() {
  if (isSpotView()) return;
  if (!lastSummary || lastSummary.symbol !== selectedSymbol) return;
  const w = windowData(lastSummary, selectedTf);
  renderMarketFuel(lastSummary);
  renderNextCandle(lastSummary);
  renderTradeDecision(lastSummary);
  if (!w) return;

  const meta = STATE_META[w.state] ?? { title: w.state, help: '' };

  $('price').textContent = lastSummary.price > 0 ? `$${fmtPrice(lastSummary.price)}` : '—';
  const coin = config?.coins?.find((c) => c.symbol === lastSummary.symbol);
  const venue =
    coin?.venue === 'equity'
      ? 'Binance TradFi perp'
      : selectedExchange === 'all'
        ? 'multi-exchange'
        : selectedExchange;
  $('symbol-label').textContent = `${coin?.label ?? lastSummary.symbol} · ${venue} · tape ≥ ${fmtUsd(coin?.minUsd ?? 0)}`;
  $('state-badge').textContent = w.state.replace(/_/g, ' ');
  $('state-badge').className = `state-badge ${stateClass(w.state)}`;
  $('state-title').textContent = meta.title;
  $('state-help').textContent = meta.help;

  const ch = w.priceChangePercent;
  const chEl = $('price-change');
  chEl.textContent = `${ch >= 0 ? '+' : ''}${ch.toFixed(3)}% in ${selectedTf}`;
  chEl.className = `price-change ${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}`;

  $('flow-window-label').textContent = TF_LABEL[selectedTf] ?? selectedTf;

  const deltaEl = $('delta');
  deltaEl.textContent = fmtUsd(w.delta);
  deltaEl.className = `value ${w.delta >= 0 ? 'pos' : 'neg'}`;

  const dp = (w.deltaPercent * 100).toFixed(0);
  $('delta-pct').textContent = w.delta >= 0 ? `${dp}% buy-side dominance` : `${Math.abs(dp)}% sell-side dominance`;

  $('score').textContent = w.largeFlowDirectionalScore;
  $('score').style.color = w.largeFlowDirectionalScore > 0 ? 'var(--buy)' : w.largeFlowDirectionalScore < 0 ? 'var(--sell)' : 'inherit';

  $('impact').textContent = w.priceImpactEfficiency;
  $('impact-help').textContent = IMPACT_HELP[w.priceImpactEfficiency] ?? '';

  $('confidence').textContent = `${Math.round(w.confidence * 100)}%`;

  const mult = w.delta >= 0 ? w.flowMultipleBuy : w.flowMultipleSell;
  $('flow-multiple').textContent =
    mult > 1 ? `${mult.toFixed(1)}× normal ${w.delta >= 0 ? 'buy' : 'sell'} flow` : 'Near normal volume';

  const total = w.aggressiveBuyVolume + w.aggressiveSellVolume || 1;
  $('buy-bar').style.width = `${(w.aggressiveBuyVolume / total) * 100}%`;
  $('sell-bar').style.width = `${(w.aggressiveSellVolume / total) * 100}%`;
  $('buy-vol').textContent = fmtUsd(w.aggressiveBuyVolume);
  $('sell-vol').textContent = fmtUsd(w.aggressiveSellVolume);

  const absBox = $('absorption-box');
  if (w.absorption.detected) {
    absBox.classList.remove('hidden');
    $('absorption-title').textContent = w.absorption.type?.replace(/_/g, ' ') ?? 'Absorption';
    $('absorption-text').textContent =
      w.absorption.type === 'BUYER_ABSORPTION'
        ? 'Heavy buying but price is not rising — sellers may be absorbing.'
        : 'Heavy selling but price is not falling — buyers may be absorbing.';
  } else {
    absBox.classList.add('hidden');
  }

  renderFlowBattle(w);
  renderCompare(lastSummary);
  renderLiquidityResponse();
}

const FUEL_STATE_LABEL = {
  LOW_FUEL: 'Low fuel',
  BALANCED_FUEL: 'Balanced',
  UPSIDE_FUEL_BUILDING: 'Buy building',
  DOWNSIDE_FUEL_BUILDING: 'Sell building',
  STRONG_UPSIDE_FUEL: 'Strong buy',
  STRONG_DOWNSIDE_FUEL: 'Strong sell',
  TWO_SIDED_HIGH_FUEL: 'Both sides',
  FORCED_BUY_FUEL: 'Forced buy',
  FORCED_SELL_FUEL: 'Forced sell',
};

let fuelGauge = { symbol: '', value: null };

function renderMarketFuel(summary) {
  const el = document.getElementById('market-fuel');
  if (!el) return;
  const label = el.querySelector('[data-fuel-label]');
  const needle = el.querySelector('[data-fuel-needle]');
  const num = el.querySelector('[data-fuel-num]');
  if (!label || !needle || !num) return;
  const fuel = summary?.windows?.['1m']?.marketFuel ?? summary?.windows?.['10s']?.marketFuel ?? null;
  if (!fuel || fuel.dataStatus === 'NO_DATA' || fuel.upsideFuel == null || fuel.fuelImbalance == null) {
    fuelGauge = { symbol: summary?.symbol ?? '', value: null };
    el.className = 'fuel-gauge';
    label.textContent = 'Fuel';
    needle.style.left = '50%';
    num.textContent = '—';
    el.title = 'Fuel waiting for trades';
    return;
  }
  if (fuelGauge.symbol !== summary.symbol) fuelGauge = { symbol: summary.symbol, value: null };
  const target = Math.max(-100, Math.min(100, fuel.fuelImbalance));
  fuelGauge.value = fuelGauge.value == null ? target : fuelGauge.value + (target - fuelGauge.value) * 0.16;
  const shown = fuelGauge.value;
  const side = fuel.state === 'FORCED_BUY_FUEL' || fuel.state === 'STRONG_UPSIDE_FUEL' || fuel.state === 'UPSIDE_FUEL_BUILDING'
    ? 'fuel-buy'
    : fuel.state === 'FORCED_SELL_FUEL' || fuel.state === 'STRONG_DOWNSIDE_FUEL' || fuel.state === 'DOWNSIDE_FUEL_BUILDING'
      ? 'fuel-sell'
      : fuel.state === 'TWO_SIDED_HIGH_FUEL'
        ? 'fuel-both'
        : '';
  el.className = `fuel-gauge ${side}`.trim();
  label.textContent = FUEL_STATE_LABEL[fuel.state] || 'Balanced';
  needle.style.left = `${((shown + 100) / 200) * 100}%`;
  const rounded = Math.round(shown);
  num.textContent = `${rounded > 0 ? '+' : ''}${rounded}`;
  const up = Math.round(fuel.upsideFuel);
  const down = Math.round(fuel.downsideFuel ?? 0);
  const orgUp = fuel.organicUpsideFuel == null ? '—' : Math.round(fuel.organicUpsideFuel);
  const orgDown = fuel.organicDownsideFuel == null ? '—' : Math.round(fuel.organicDownsideFuel);
  const forcedUp = fuel.forcedUpsideFuel == null ? '—' : Math.round(fuel.forcedUpsideFuel);
  const forcedDown = fuel.forcedDownsideFuel == null ? '—' : Math.round(fuel.forcedDownsideFuel);
  el.title = [
    'Fuel for the last minute. The bar eases so it does not jump every trade.',
    `Buy fuel ${up} · sell fuel ${down}`,
    `Organic buy ${orgUp} · organic sell ${orgDown}`,
    `Forced buy ${forcedUp} · forced sell ${forcedDown}`,
    'Left is sell fuel. Right is buy fuel. The number is buy minus sell.',
  ].join('\n');
}

function renderNextCandle(summary) {
  const el = document.getElementById('next-candle');
  if (!el) return;
  const call = summary?.windows?.['1m']?.nextCandle ?? null;
  const direction = call?.direction;
  const probability = Number(call?.probability);
  if (!call?.shown || (direction !== 'UP' && direction !== 'DOWN') || !Number.isFinite(probability)) {
    el.className = 'next-candle quiet';
    el.textContent = 'Next —';
    el.title = call?.note || 'Next 1-minute candle stays quiet until this setup has happened enough times and the recent candles agreed.';
    return;
  }
  const up = direction === 'UP';
  el.className = `next-candle ${up ? 'up' : 'down'}`;
  el.textContent = `Next ${up ? 'up' : 'down'} ${Math.round(probability)}%`;
  el.title = call.note || 'Chance the open 1-minute candle closes this way.';
}

function renderTradeDecision(summary) {
  const el = document.getElementById('trade-decision');
  if (!el) return;
  const d =
    summary?.windows?.['1m']?.tradeDecision ??
    summary?.windows?.[selectedTf]?.tradeDecision ??
    summary?.windows?.['10s']?.tradeDecision ??
    null;
  if (!d || !d.action) {
    el.className = 'trade-decision wait';
    el.textContent = 'WAIT';
    el.title = 'Trade decision waiting for window data';
    return;
  }
  const action = String(d.action).toUpperCase();
  el.className = `trade-decision ${action === 'LONG' ? 'long' : action === 'SHORT' ? 'short' : 'wait'}`;
  const conf = Number.isFinite(d.confidence) ? Math.round(d.confidence) : null;
  if (action === 'WAIT') {
    const blockers = (d.blockers ?? []).slice(0, 3).map(fmtDecisionToken);
    el.textContent = blockers.length ? `WAIT · ${blockers.join(' · ')}` : 'WAIT';
  } else {
    el.textContent = conf != null ? `${action} · ${conf}` : action;
  }
  const why = (d.reasons ?? []).slice(0, 6).map(fmtDecisionToken);
  const block = (d.blockers ?? []).slice(0, 6).map(fmtDecisionToken);
  const lines = [
    `TRADE DECISION  ${action}${conf != null ? `  confidence ${conf}` : ''}`,
    d.entryQuality ? `Quality  ${d.entryQuality}` : '',
    why.length ? `Why\n  ${why.join('\n  ')}` : '',
    block.length ? `Blocked by\n  ${block.join('\n  ')}` : '',
    d.strategyVersion ? `Version  ${d.strategyVersion}` : '',
  ].filter(Boolean);
  el.title = lines.join('\n\n');
}

function fmtDecisionToken(v) {
  return String(v || '').replace(/_/g, ' ').toLowerCase();
}

function battleLabel(s) {
  return (s ?? '—').replace(/_/g, ' ');
}

function renderFlowBattle(w) {
  const b = w?.flowBattle;
  if (!b) {
    if ($('battle-winner')) $('battle-winner').textContent = '—';
    return;
  }
  const set = (id, v) => { if ($(id)) $(id).textContent = v; };
  set('battle-agg-buy', Math.round(b.battle?.aggressiveBuyerStrength ?? 0));
  set('battle-pas-sell', Math.round(b.battle?.passiveSellerStrength ?? 0));
  set('battle-agg-sell', Math.round(b.battle?.aggressiveSellerStrength ?? 0));
  set('battle-pas-buy', Math.round(b.battle?.passiveBuyerStrength ?? 0));
  set('battle-winner', `Winner: ${battleLabel(b.winner?.winner)}`);
  set('battle-state', battleLabel(b.state));
  const conf = Math.round((b.winner?.confidence ?? 0) * 100);
  set('battle-conf', `Confidence ${conf}% · not a probability`);
  const ev = (b.winner?.evidence ?? []).slice(0, 3).join(' · ');
  if ($('battle-evidence')) $('battle-evidence').textContent = ev;
}

function renderCompare(summary) {
  const impulse = summary.windows['10s'];
  const sustained = summary.windows['5m'];
  if (!impulse || !sustained) return;

  const rows = [
    { label: '10s impulse', w: impulse, desc: 'Right now' },
    { label: '5m sustained', w: sustained, desc: 'Still going?' },
  ];

  $('compare-row').innerHTML = rows
    .map(({ label, w, desc }) => {
      const meta = STATE_META[w.state]?.title ?? w.state;
      return `
      <div class="compare-card">
        <div class="compare-label">${label} <span class="muted">${desc}</span></div>
        <div class="compare-state ${stateClass(w.state)}">${meta}</div>
        <div class="compare-delta" style="color:${w.delta >= 0 ? 'var(--buy)' : 'var(--sell)'}">${fmtUsd(w.delta)} net</div>
        <div class="compare-sub">${(w.deltaPercent * 100).toFixed(0)}% side dominance · ${w.priceImpactEfficiency} impact</div>
      </div>`;
    })
    .join('');
}

function isCompareMode() {
  return dataMode === 'compare';
}

function lrLabel(value) {
  return String(value ?? '—').replace(/_/g, ' ');
}

function currentLiquidityResponse() {
  const tfKey = String(chartTfMinutes);
  if (isSpotView()) {
    const base = lastSpotFlow?.liquidityResponse;
    if (!base) return null;
    const tf = base.byTf?.[tfKey] ?? base.byTf?.[chartTfMinutes];
    return tf ? { ...base, ...tf } : base;
  }
  const w = lastSummary?.windows?.['1m'] ?? lastSummary?.windows?.[selectedTf] ?? lastSummary?.windows?.['10s'];
  const base = w?.liquidityResponse;
  if (!base) return null;
  const tf = base.byTf?.[tfKey] ?? base.byTf?.[chartTfMinutes];
  return tf && chartTfMinutes >= 1 ? { ...base, ...tf } : base;
}

function lrTone(state) {
  if (!state) return '';
  if (state.includes('ABSORB') || state.includes('DEFEND')) return 'abs';
  if (state.includes('VACUUM')) return 'vac';
  if (state.includes('BUY')) return 'buy';
  if (state.includes('SELL')) return 'sell';
  return '';
}

function lrMetric(label, value, cls = '') {
  return `<div class="lr-metric"><span class="k">${label}</span><span class="v ${cls}">${value}</span></div>`;
}

function lrTip(text, title) {
  if (!title) return text;
  return `<span class="lr-tip" title="${String(title).replace(/"/g, '&quot;')}">${text}</span>`;
}

function depthChangeLabel(depth) {
  if (!depth || depth.changePercent == null) {
    return depth?.changeReason ? `UNKNOWN · ${String(depth.changeReason).replace(/_/g, ' ')}` : 'UNKNOWN';
  }
  const n = depth.changePercent;
  return `${n >= 0 ? '+' : ''}${n.toFixed(0)}%`;
}

function renderLiquidityResponse() {
  const el = $('lr-metrics');
  if (!el) return;
  const lr = currentLiquidityResponse();
  const stateEl = $('lr-state');
  const confEl = $('lr-conf');
  const whyEl = $('lr-why');
  const revEl = $('lr-reversal');
  const primaryEl = $('lr-primary');
  if (!lr) {
    if (stateEl) {
      stateEl.textContent = 'BALANCED';
      stateEl.className = 'lr-state';
    }
    if (confEl) {
      confEl.textContent = 'LOW';
      confEl.className = 'lr-conf';
    }
    if (primaryEl) primaryEl.innerHTML = '';
    el.innerHTML = lrMetric('Aggression', '—') + lrMetric('Executed', '—') + lrMetric('Delta', '—');
    if (whyEl) whyEl.classList.add('hidden');
    if (revEl) revEl.classList.add('hidden');
    return;
  }
  const score = Number.isFinite(lr.confidenceScore) ? Math.round(lr.confidenceScore) : (lr.confidence === 'HIGH' ? 80 : lr.confidence === 'MEDIUM' ? 55 : 22);
  const confLabel = lr.confidence ?? (score >= 70 ? 'HIGH' : score >= 40 ? 'MEDIUM' : 'LOW');
  const mechanics = lr.marketMechanics ?? lr.state ?? 'BALANCED';
  if (stateEl) {
    stateEl.textContent = lrLabel(mechanics);
    stateEl.className = `lr-state ${lrTone(mechanics)}`;
  }
  if (confEl) {
    confEl.textContent = `${confLabel} · ${score} / 100`;
    confEl.className = `lr-conf ${String(confLabel).toLowerCase()}`;
  }
  const cross = isCompareMode() && lr.compare
    ? lrLabel(lr.compare.note || lr.compare.relation)
    : 'N/A';
  if (primaryEl) {
    primaryEl.innerHTML = [
      lrMetric('State', lrLabel(lr.state), lrTone(lr.state)),
      lrMetric('Confidence', `${score} / 100`, String(confLabel).toLowerCase()),
      lrMetric('Data quality', `${Math.round(lr.dataQuality ?? 0)} / 100`),
      lrMetric('Data consistency', `${Math.round(lr.dataConsistency ?? lr.consistency?.score ?? 0)} / 100`),
      lrMetric('Effort vs result', lrLabel(lr.effort)),
      lrMetric('Cross-market', cross),
      lrMetric('Entry context', lrLabel(lr.entryContext ?? 'NO_ENTRY')),
    ].join('');
  }
  const px = lr.priceMovePercent ?? 0;
  const buyPct = lr.norms?.aggressiveBuy?.percentile;
  const sellPct = lr.norms?.aggressiveSell?.percentile;
  const movePct = lr.norms?.priceDisplacement?.percentile;
  const ask = lr.askDepth;
  const bid = lr.bidDepth;
  const da = lr.deltaAnalysis;
  el.innerHTML = `
    <div class="lr-section">
      <h3>Aggression</h3>
      ${lrMetric('Aggressive buy', buyPct == null ? '—' : lrTip(`${Math.round(buyPct)}th · ${lrLabel(percentileBandUi(buyPct))}`, percentileTip(buyPct)))}
      ${lrMetric('Aggressive sell', sellPct == null ? '—' : lrTip(`${Math.round(sellPct)}th · ${lrLabel(percentileBandUi(sellPct))}`, percentileTip(sellPct)))}
      ${lrMetric('Delta', `${fmtUsd(lr.delta ?? 0)}${da?.direction ? ` · ${da.direction}` : ''}`, (lr.delta ?? 0) >= 0 ? 'pos' : 'neg')}
    </div>
    <div class="lr-section">
      <h3>Ask response</h3>
      ${lrMetric('Current depth', fmtUsd(ask?.current ?? 0))}
      ${lrMetric('Depth percentile', ask?.currentPercentile == null ? '—' : lrTip(`${Math.round(ask.currentPercentile)}th`, percentileTip(ask.currentPercentile)))}
      ${lrMetric('Depth change', lrTip(depthChangeLabel(ask), askChangeTip(ask)))}
      ${lrMetric('Consumed', fmtUsd(ask?.consumed ?? 0))}
      ${lrMetric('Cancelled', fmtUsd(ask?.cancelled ?? 0))}
      ${lrMetric('Replenished', fmtUsd(ask?.replenished ?? 0))}
      ${lrMetric('State', lrLabel(ask?.changeState ?? lr.askResponse ?? '—'))}
    </div>
    <div class="lr-section">
      <h3>Bid response</h3>
      ${lrMetric('Current depth', fmtUsd(bid?.current ?? 0))}
      ${lrMetric('Depth percentile', bid?.currentPercentile == null ? '—' : lrTip(`${Math.round(bid.currentPercentile)}th`, percentileTip(bid.currentPercentile)))}
      ${lrMetric('Depth change', lrTip(depthChangeLabel(bid), askChangeTip(bid)))}
      ${lrMetric('Consumed', fmtUsd(bid?.consumed ?? 0))}
      ${lrMetric('Cancelled', fmtUsd(bid?.cancelled ?? 0))}
      ${lrMetric('Replenished', fmtUsd(bid?.replenished ?? 0))}
      ${lrMetric('State', lrLabel(bid?.changeState ?? lr.bidResponse ?? '—'))}
    </div>
    <div class="lr-section">
      <h3>Price response</h3>
      ${lrMetric('Move', `${px >= 0 ? '+' : ''}${px.toFixed(2)}%`, px > 0 ? 'pos' : px < 0 ? 'neg' : '')}
      ${lrMetric('Displacement', movePct == null ? '—' : lrTip(`${Math.round(movePct)}th percentile`, percentileTip(movePct)))}
      ${lrMetric('Efficiency', lr.efficiency ?? '—')}
    </div>`;
  if (whyEl) {
    const facts = [...(lr.why ?? [])];
    if (isCompareMode() && lr.compare) {
      facts.push({
        label: 'Spot/Futures confirmation',
        value: lr.compare.confirmed ? 'YES' : lr.compare.relation.replace(/_/g, ' '),
      });
    }
    whyEl.classList.toggle('hidden', !facts.length);
    whyEl.innerHTML = facts.length
      ? `<strong>WHY?</strong><ul>${facts.map((f) => `<li>${lrTip(`${f.label}: ${f.value}`, f.tooltip || f.detail || '')}</li>`).join('')}</ul>`
      : '';
  }
  if (revEl) {
    const rev = lr.reversal;
    if (rev?.detected) {
      revEl.classList.remove('hidden');
      revEl.textContent = `POTENTIAL REVERSAL CONDITIONS DETECTED · ${(rev.kind ?? '').toLowerCase()} · ${(rev.reasons ?? []).join(' · ')}`;
    } else {
      revEl.classList.add('hidden');
      revEl.textContent = '';
    }
  }
}

function percentileBandUi(p) {
  if (p < 20) return 'VERY_LOW';
  if (p < 40) return 'LOW';
  if (p < 60) return 'NORMAL';
  if (p < 80) return 'ELEVATED';
  if (p < 95) return 'HIGH';
  return 'EXTREME';
}

function percentileTip(p) {
  const n = Math.round(Number(p) || 0);
  return `This value is higher than ${n}% and lower than ${100 - n}% of comparable historical observations.`;
}

function askChangeTip(depth) {
  if (!depth) return '';
  if (depth.changePercent == null) {
    return 'Displayed band depth change is unknown because the previous snapshot was missing, reset, or unsynchronized.';
  }
  const dir = depth.changePercent >= 0 ? 'increased' : 'decreased';
  return `Displayed ask/bid liquidity inside the configured price band ${dir} ${Math.abs(depth.changePercent).toFixed(0)}% relative to the previous valid snapshot.`;
}

function updateSummary(s) {
  const market = s.market === 'spot' ? 'spot' : 'perp';
  summariesByMarket[market][s.symbol] = s;
  if (market === 'perp') {
    summaries[s.symbol] = s;
    // Never paint Market Battle for a different coin (stops BTC flash on /sol).
    if (s.symbol === selectedSymbol && !isSpotView()) {
      lastSummary = s;
      updateUi();
    }
  }
}

function setStatus(connected, message) {
  const el = $('status');
  el.textContent = connected ? (message || 'Live') : message;
  // Match Connecting / Reconnecting / Connection error (case-insensitive).
  const connecting = !connected && /connect/i.test(message || '');
  el.className = `status ${connected ? 'live' : connecting ? 'connecting' : 'offline'}`;
}

function refreshStatus() {
  if (fpLiveSocket?.readyState !== WebSocket.OPEN) {
    setStatus(false, 'Reconnecting…');
    return;
  }
  const s = feedStatus[footprintMarket()] ?? feedStatus.perp;
  setStatus(s.connected, s.message || (s.connected ? 'Live' : 'Connecting…'));
}

function setupDataMode() {
  $('data-mode-tabs')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-mode]');
    if (!btn) return;
    applyDataMode(btn.dataset.mode);
    syncCoinRoute();
  });
  $('imb-ratio')?.addEventListener('change', () => {
    const n = Number($('imb-ratio').value);
    if (Number.isFinite(n) && n >= 1.2) imbalanceRatio = n;
    scheduleDraw();
  });
}

function applyDataMode(mode) {
  if (mode !== 'perp' && mode !== 'spot') return;
  dataMode = mode;
  document.querySelectorAll('#data-mode-tabs [data-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === mode);
  });
  const spot = isSpotView();
  $('chart-title').textContent = mode === 'perp' ? 'Order flow footprint' : 'Spot order flow footprint';
  $('chart-hint').textContent =
    'Cells = aggressive fills. Ladder: resting book · solid = consumed (filled) · hatched pink = pulled. Absorption = consumed but price stalled.';
  $('imb-cfg').classList.toggle('hidden', !spot);
  refreshStatus();
  const coins = visibleCoins();
  if (coins.length && !coins.some((coin) => coin.symbol === selectedSymbol)) selectedSymbol = coins[0].symbol;
  initChart();
  seedFootprintKlines();
  subscribeFootprint();
  scheduleDraw();
}

function spotWindow(snap, tfMinutes = chartTfMinutes) {
  return snap?.windows?.[String(tfMinutes)] ?? snap?.windows?.['1'] ?? snap?.windows?.[1] ?? null;
}

function flowTitle(flow) {
  if (!flow) return 'SPOT';
  if (flow.includes('BUYING')) return 'SPOT BUYERS';
  if (flow.includes('SELLING')) return 'SPOT SELLERS';
  return 'SPOT BALANCED';
}

function updateSpotUi() {
  const snap = lastSpotFlow;
  if (!snap || snap.symbol !== selectedSymbol) {
    renderSpotHud(null);
    renderSpotCompare();
    renderLiquidityResponse();
    return;
  }
  const w = spotWindow(snap) ?? snap.aggregated;
  const coin = config?.coins?.find((c) => c.symbol === snap.symbol);
  const venue = selectedExchange === 'all' ? 'multi-exchange spot' : `${selectedExchange} spot`;
  $('symbol-label').textContent = `${coin?.label ?? snap.symbol} · ${venue}`;
  if (w && $('price')) {
    $('price').textContent = snap.price > 0 ? `$${fmtPrice(snap.price)}` : '—';
    const ch = w.efficiency?.priceChangePercent ?? 0;
    const chEl = $('price-change');
    chEl.textContent = `${ch >= 0 ? '+' : ''}${ch.toFixed(3)}% in ${tfShort(chartTfMinutes)}`;
    chEl.className = `price-change ${ch > 0 ? 'up' : ch < 0 ? 'down' : ''}`;
    $('state-badge').textContent = (w.flow ?? 'BALANCED').replace(/_/g, ' ');
    $('state-badge').className = `state-badge ${w.flow?.includes('BUY') ? 'buy-flow' : w.flow?.includes('SELL') ? 'sell-flow' : w.flags?.length ? 'absorption' : ''}`;
    $('state-title').textContent = flowTitle(w.flow);
    const flags = (w.flags ?? []).map((f) => f.replace(/_/g, ' ')).join(' · ');
    $('state-help').textContent = flags
      ? flags
      : 'Spot footprint measures executed aggressive buys and sells — not resting limit orders.';
    $('delta').textContent = fmtUsd(w.delta);
    $('delta').className = `value ${w.delta >= 0 ? 'pos' : 'neg'}`;
    $('delta-pct').textContent = `${w.deltaPercent >= 0 ? '+' : ''}${(w.deltaPercent * 100).toFixed(1)}% delta`;
    $('impact').textContent = w.efficiency?.rank ?? '—';
    $('impact-help').textContent = (w.efficiency?.effortVsResult ?? '').replace(/_/g, ' ');
    $('score').textContent = w.cvdDirection === 'UP' ? 'CVD ↑' : w.cvdDirection === 'DOWN' ? 'CVD ↓' : 'CVD →';
    $('score').style.color = w.cvdDirection === 'UP' ? 'var(--buy)' : w.cvdDirection === 'DOWN' ? 'var(--sell)' : 'inherit';
    $('confidence').textContent = w.absorption?.detected ? `${Math.round(w.absorption.confidence * 100)}%` : '—';
    $('flow-multiple').textContent = w.absorption?.type ? w.absorption.type.replace(/_/g, ' ') : 'No absorption';
    const total = (w.aggressiveBuyVolume ?? 0) + (w.aggressiveSellVolume ?? 0) || 1;
    $('buy-bar').style.width = `${((w.aggressiveBuyVolume ?? 0) / total) * 100}%`;
    $('sell-bar').style.width = `${((w.aggressiveSellVolume ?? 0) / total) * 100}%`;
    $('buy-vol').textContent = fmtUsd(w.aggressiveBuyVolume ?? 0);
    $('sell-vol').textContent = fmtUsd(w.aggressiveSellVolume ?? 0);
    const absBox = $('absorption-box');
    if (w.absorption?.detected) {
      absBox.classList.remove('hidden');
      $('absorption-title').textContent = w.absorption.type.replace(/_/g, ' ');
      $('absorption-text').textContent = w.absorption.type === 'PASSIVE_SELL_ABSORPTION'
        ? 'Aggressive spot buying is not lifting price — passive sellers appear to be absorbing. Not a trade signal.'
        : 'Aggressive spot selling is not dropping price — passive buyers appear to be absorbing. Not a trade signal.';
    } else {
      absBox.classList.add('hidden');
    }
  }
  renderSpotHud(snap);
  renderSpotCompare();
  renderLiquidityResponse();
}

function renderSpotHud(snap) {
  const el = $('spot-hud');
  if (!el) return;
  if (!snap) {
    el.innerHTML = '';
    return;
  }
  const w = spotWindow(snap) ?? snap.aggregated;
  const title = flowTitle(w.flow);
  const cls = title.includes('BUY') ? 'buy' : title.includes('SELL') ? 'sell' : 'neutral';
  const cvd = w.cvdDirection === 'UP' ? '↑' : w.cvdDirection === 'DOWN' ? '↓' : '→';
  const venueBits = SPOT_EXCHANGES.map((id) => {
    const v = snap.exchanges?.[id];
    if (!v) return `${id}: —`;
    return `${id[0].toUpperCase()}${id.slice(1)} ${fmtUsd(v.delta)}`;
  });
  el.innerHTML = `
    <div class="spot-hud-title ${cls}">${title}</div>
    <div class="spot-hud-metric"><span class="label">Agg Buy</span><span class="value pos">${fmtUsd(w.aggressiveBuyVolume)}</span></div>
    <div class="spot-hud-metric"><span class="label">Agg Sell</span><span class="value neg">${fmtUsd(w.aggressiveSellVolume)}</span></div>
    <div class="spot-hud-metric"><span class="label">Delta</span><span class="value ${w.delta >= 0 ? 'pos' : 'neg'}">${fmtUsd(w.delta)}</span></div>
    <div class="spot-hud-metric"><span class="label">Delta %</span><span class="value ${w.delta >= 0 ? 'pos' : 'neg'}">${w.deltaPercent >= 0 ? '+' : ''}${(w.deltaPercent * 100).toFixed(1)}%</span></div>
    <div class="spot-hud-metric"><span class="label">CVD</span><span class="value">${cvd}</span></div>
    <div class="spot-hud-metric"><span class="label">Efficiency</span><span class="value">${w.efficiency?.rank ?? '—'}</span></div>
    <div class="spot-hud-ex">${venueBits.join(' · ')} · Agg ${fmtUsd(snap.aggregated?.delta ?? w.delta)}</div>`;
}

function sfRow(k, v, cls = '') {
  return `<div class="sf-row"><span class="k">${k}</span><span class="v ${cls}">${v}</span></div>`;
}

function renderSpotCompare() {
  const panel = $('spot-compare-panel');
  if (!panel || panel.classList.contains('hidden')) return;
  const snap = lastSpotFlow;
  const w = snap ? spotWindow(snap) : null;
  const cmp = snap?.comparison;
  const fut = summaries[selectedSymbol]?.windows?.['1m'] ?? summaries[selectedSymbol]?.windows?.['5m'];
  const futLr = fut?.liquidityResponse;
  const cmpLr = snap?.liquidityResponse?.compare;
  const priceCh = w?.efficiency?.priceChangePercent ?? 0;
  $('sf-price').textContent = snap?.price ? `${priceCh >= 0 ? '+' : ''}${priceCh.toFixed(2)}%` : '—';
  const interp = lrLabel(cmpLr?.note || cmpLr?.relation || cmp?.interpretation || 'UNRESOLVED');
  const interpEl = $('sf-interpretation');
  interpEl.textContent = interp;
  interpEl.className = `sf-interpretation ${
    interp.includes('DIVERGENCE') || interp.includes('COVERING') || interp.includes('LIQUIDATION') || interp.includes('INEFFICIENT') ? 'warn'
      : interp.includes('SELL') ? 'sell'
      : interp.includes('BUY') ? 'buy' : ''
  }`;

  const spotLeg = cmpLr?.spot;
  const futLeg = cmpLr?.futures;
  const spotLr = snap?.liquidityResponse;
  $('sf-spot').innerHTML = `<h3>Spot</h3>
    ${sfRow('State', lrLabel(spotLeg?.state ?? spotLr?.state ?? w?.flow ?? '—'))}
    ${sfRow('Agg Buy', fmtUsd(w?.aggressiveBuyVolume ?? 0), 'pos')}
    ${sfRow('Agg Sell', fmtUsd(w?.aggressiveSellVolume ?? 0), 'neg')}
    ${sfRow('Delta', fmtUsd(spotLeg?.delta ?? w?.delta ?? 0), (spotLeg?.delta ?? w?.delta ?? 0) >= 0 ? 'pos' : 'neg')}
    ${sfRow('CVD', (spotLeg?.cvdDirection ?? w?.cvdDirection) === 'UP' ? '↑' : (spotLeg?.cvdDirection ?? w?.cvdDirection) === 'DOWN' ? '↓' : '→')}
    ${sfRow('Efficiency', spotLeg?.efficiency ?? w?.efficiency?.rank ?? '—')}
    ${sfRow('Liquidity', lrLabel(spotLeg?.bookResponse ?? spotLr?.askResponse ?? '—'))}`;

  const oi = futLeg?.oiChangePercent ?? futLr?.oiChangePercent;
  const shortLiq = futLeg?.shortLiquidationUsd ?? fut?.forcedBuyVolume ?? 0;
  const longLiq = futLeg?.longLiquidationUsd ?? fut?.forcedSellVolume ?? 0;
  $('sf-futures').innerHTML = `<h3>Futures</h3>
    ${sfRow('State', lrLabel(futLeg?.state ?? futLr?.state ?? '—'))}
    ${sfRow('Agg Buy', fmtUsd(fut?.aggressiveBuyVolume ?? 0), 'pos')}
    ${sfRow('Agg Sell', fmtUsd(fut?.aggressiveSellVolume ?? 0), 'neg')}
    ${sfRow('Delta', fmtUsd(futLeg?.delta ?? fut?.delta ?? 0), (futLeg?.delta ?? fut?.delta ?? 0) >= 0 ? 'pos' : 'neg')}
    ${sfRow('OI', oi == null ? '—' : `${oi >= 0 ? '+' : ''}${oi.toFixed(2)}%`)}
    ${sfRow('OI context', lrLabel(futLeg?.oiInterpretation ?? futLr?.oiInterpretation ?? '—'))}
    ${sfRow('Short liq', fmtUsd(shortLiq))}
    ${sfRow('Long liq', fmtUsd(longLiq))}
    ${sfRow('Efficiency', futLeg?.efficiency ?? futLr?.efficiency ?? '—')}`;

  const combinedEl = $('sf-combined');
  if (combinedEl) {
    const conf = cmpLr?.confidenceScore ?? 0;
    combinedEl.innerHTML = `<h3>Combined</h3>
      ${sfRow('Cross-market', interp)}
      ${sfRow('Confidence', `${Math.round(conf)} / 100`)}
      ${sfRow('Confirmed', cmpLr?.confirmed ? 'YES' : 'NO')}
      ${sfRow('Entry', lrLabel(spotLr?.entryContext ?? 'NO_ENTRY'))}`;
  }

  const bits = SPOT_EXCHANGES.map((id) => {
    const v = snap?.exchanges?.[id];
    return v ? `${id}: ${fmtUsd(v.delta)}` : null;
  }).filter(Boolean);
  $('sf-exchanges').textContent = bits.length ? `Venue delta · ${bits.join(' · ')}` : '';

  const sfLiq = $('sf-liquidity');
  if (sfLiq) {
    if (!cmpLr) {
      sfLiq.textContent = 'Cross-market confirmation: waiting for independent spot and futures books…';
    } else {
      sfLiq.innerHTML = `<strong>${interp}</strong>
        · Spot ${lrLabel(cmpLr.spot.aggression)} · ${lrLabel(cmpLr.spot.bookResponse)} · ${cmpLr.spot.efficiency} efficiency
        · Futures ${lrLabel(cmpLr.futures.aggression)} · ${lrLabel(cmpLr.futures.bookResponse)} · ${cmpLr.futures.efficiency} efficiency
        ${cmpLr.futures.oiChangePercent == null ? '' : ` · OI ${cmpLr.futures.oiChangePercent >= 0 ? '+' : ''}${cmpLr.futures.oiChangePercent.toFixed(2)}%`}
        ${cmpLr.inefficient ? ' · inefficient' : ''}`;
    }
  }
}

function ingestSpotFlow(snapshot) {
  if (!snapshot?.symbol) return;
  spotFlowBySymbol[snapshot.symbol] = snapshot;
  const w = spotWindow(snapshot, 1) ?? snapshot.aggregated;
  if (isSpotView()) {
    const el = $(`delta-${snapshot.symbol}`);
    if (el && w) {
      el.textContent = fmtUsd(w.delta);
      el.className = `coin-delta ${w.delta > 0 ? 'pos' : w.delta < 0 ? 'neg' : ''}`;
    }
    const tabEl = $(`tab-delta-${snapshot.symbol}`);
    if (tabEl && w) {
      tabEl.textContent = fmtUsd(w.delta);
      tabEl.className = `open-tab-delta ${w.delta > 0 ? 'pos' : w.delta < 0 ? 'neg' : ''}`;
    }
  }
  if (snapshot.symbol === selectedSymbol) {
    lastSpotFlow = snapshot;
    if (isSpotView()) updateSpotUi();
  }
}

function setupTabs() {
  $('tf-tabs')?.addEventListener?.('click', (e) => {
    const btn = e.target.closest('.tf-tab');
    if (!btn) return;
    selectedTf = btn.dataset.tf;
    document.querySelectorAll('#tf-tabs .tf-tab').forEach((b) => b.classList.toggle('active', b === btn));
    if (isSpotView()) updateSpotUi();
    else updateUi();
  });
}

// ═══════ Footprint / Order Flow Chart (canvas-based) ═══════

const CHART_TFS = [1, 5, 15, 30, 45, 60, 120, 240, 1440];
let chartTfMinutes = 15;
const FP_COLS_KEY = 'fpGridCols';
const FP_COLS_MIN = 1;
const FP_COLS_MAX = 4;
const FP_FLOW_LOOKBACK_KEY = 'fpFlowLookback';
const FP_FLOW_LOOKBACK_OPTIONS = [8, 16, 24, 32, 48, 64];
const FP_FLOW_LOOKBACK_DEFAULT = 32;

function readFpCols() {
  const n = Number(localStorage.getItem(FP_COLS_KEY));
  if (!Number.isFinite(n)) return 1;
  return Math.min(FP_COLS_MAX, Math.max(FP_COLS_MIN, Math.round(n)));
}

function readFpFlowLookback() {
  const n = Number(localStorage.getItem(FP_FLOW_LOOKBACK_KEY));
  if (!Number.isFinite(n)) return FP_FLOW_LOOKBACK_DEFAULT;
  const rounded = Math.round(n);
  return FP_FLOW_LOOKBACK_OPTIONS.includes(rounded) ? rounded : FP_FLOW_LOOKBACK_DEFAULT;
}

// Whole-app zoom (same effect as browser Cmd/Ctrl +/-), so the denser layout
// is the default instead of having to zoom the browser out by hand.
const UI_ZOOM_KEY = 'uiZoom';
const UI_ZOOM_OPTIONS = [0.5, 0.67, 0.75, 0.8, 0.9, 1];
const UI_ZOOM_DEFAULT = 0.67;

function readUiZoom() {
  const n = Number(localStorage.getItem(UI_ZOOM_KEY));
  return UI_ZOOM_OPTIONS.includes(n) ? n : UI_ZOOM_DEFAULT;
}

let uiZoom = readUiZoom();

function applyUiZoom(z = uiZoom) {
  const n = Number(z);
  uiZoom = UI_ZOOM_OPTIONS.includes(n) ? n : UI_ZOOM_DEFAULT;
  localStorage.setItem(UI_ZOOM_KEY, String(uiZoom));
  const root = document.documentElement;
  root.style.zoom = String(uiZoom);
  root.style.setProperty('--ui-zoom', String(uiZoom));
  const select = document.getElementById('ui-zoom-select');
  if (select && select.value !== String(uiZoom)) select.value = String(uiZoom);
}

applyUiZoom();

/** Rendered-to-layout scale of an element; converts clientX/Y deltas into CSS px under zoom. */
function zoomOf(el) {
  const w = el?.offsetWidth;
  if (!w) return 1;
  const k = el.getBoundingClientRect().width / w;
  return Number.isFinite(k) && k > 0 ? k : 1;
}

// STERM research overlay (src/footprint/sterm.ts → public/sterm.js).
const FP_STERM_KEY = 'fpStermMode';
const FP_STERM_MODES = ['OFF', 'MEMORY', 'SURPRISE', 'ABSORB'];
let fpStermMode = (() => {
  const v = localStorage.getItem(FP_STERM_KEY);
  return FP_STERM_MODES.includes(v) ? v : 'OFF';
})();
const stermEngines = new Map();

function applyStermMode(mode = fpStermMode) {
  fpStermMode = FP_STERM_MODES.includes(mode) ? mode : 'OFF';
  localStorage.setItem(FP_STERM_KEY, fpStermMode);
  const select = document.getElementById('fp-sterm-select');
  if (select && select.value !== fpStermMode) select.value = fpStermMode;
  scheduleDraw();
}

// Effort–response disagreement (src/footprint/disagreement.ts → public/disagreement.js).
// Threshold preset from the "Dis" select; fine-tune with a JSON override in
// localStorage 'fpDisConfig', e.g. {"minImbalance":0.3,"distanceScale":6}.
const FP_DIS_KEY = 'fpDisMode';
const FP_DIS_CONFIG_KEY = 'fpDisConfig';
const FP_DIS_MODES = ['OFF', 'STRICT', 'NORMAL', 'LOOSE', 'RAW'];
/** Extra footer room so the BD / SD / DB row under the delta labels never clips. */
const DIS_FOOT_H = 12;
let fpDisMode = (() => {
  const v = localStorage.getItem(FP_DIS_KEY);
  return FP_DIS_MODES.includes(v) ? v : 'NORMAL';
})();
const disTrackers = new Map();

function disConfig(mode = fpDisMode) {
  const preset = DISAGREEMENT_PRESETS[mode] ?? {};
  let override = {};
  try {
    override = JSON.parse(localStorage.getItem(FP_DIS_CONFIG_KEY) || '{}') || {};
  } catch {
    override = {};
  }
  try {
    return resolveDisagreementConfig({ ...preset, ...override });
  } catch (err) {
    console.warn(`Ignoring ${FP_DIS_CONFIG_KEY}:`, err?.message ?? err);
    return resolveDisagreementConfig(preset);
  }
}

function applyDisMode(mode = fpDisMode) {
  fpDisMode = FP_DIS_MODES.includes(mode) ? mode : 'NORMAL';
  localStorage.setItem(FP_DIS_KEY, fpDisMode);
  const select = document.getElementById('fp-dis-select');
  if (select && select.value !== fpDisMode) select.value = fpDisMode;
  resizeAllFpViews();
  scheduleDraw();
}

// Market context labels (src/footprint/market-context.ts → public/market-context.js).
// Fine-tune with a JSON override in localStorage 'fpCtxConfig', e.g. {"expansionBodyAtr":1.5,"retainMin":0.6}.
const FP_CTX_KEY = 'fpCtxMode';
const FP_CTX_CONFIG_KEY = 'fpCtxConfig';
/** Footer room for the three context label lines. */
const CTX_FOOT_H = 46;
let fpCtxMode = localStorage.getItem(FP_CTX_KEY) === 'ON' ? 'ON' : 'OFF';
const ctxTrackers = new Map();

function ctxConfig() {
  let override = {};
  try {
    override = JSON.parse(localStorage.getItem(FP_CTX_CONFIG_KEY) || '{}') || {};
  } catch {
    override = {};
  }
  // Box thresholds follow the Dis preset so BD / SD here match the BD / SD row.
  const disagreement = fpDisMode === 'OFF' ? {} : (DISAGREEMENT_PRESETS[fpDisMode] ?? {});
  try {
    return resolveMarketContextConfig({ ...override, disagreement: { ...disagreement, ...(override.disagreement || {}) } });
  } catch (err) {
    console.warn(`Ignoring ${FP_CTX_CONFIG_KEY}:`, err?.message ?? err);
    return resolveMarketContextConfig({ disagreement });
  }
}

function applyCtxMode(mode = fpCtxMode) {
  fpCtxMode = mode === 'ON' ? 'ON' : 'OFF';
  localStorage.setItem(FP_CTX_KEY, fpCtxMode);
  const select = document.getElementById('fp-ctx-select');
  if (select && select.value !== fpCtxMode) select.value = fpCtxMode;
  resizeAllFpViews();
  scheduleDraw();
}

// Agreement migration layers (src/footprint/agreement-migration.ts → public/agreement-migration.js).
// A = BA / SA centre lines, B = BD / SD markers, C = unresolved zones, D = transition labels, E = context panel.
// Fine-tune with a JSON override in localStorage 'fpAgreeConfig', e.g. {"unresolvedExpiry":6,"overlapMin":0.6}.
const FP_AGREE_KEY = 'fpAgreeLayers';
const FP_AGREE_CONFIG_KEY = 'fpAgreeConfig';
const AGREE_LAYER_IDS = ['A', 'B', 'C', 'D', 'E'];
let fpAgreeLayers = readAgreeLayers();
const agreeTrackers = new Map();
/** Bucketed levels of completed bars, reused across redraws. */
const agreeLevelCache = new WeakMap();

function readAgreeLayers() {
  try {
    const raw = JSON.parse(localStorage.getItem(FP_AGREE_KEY) || '{}') || {};
    return Object.fromEntries(AGREE_LAYER_IDS.map((id) => [id, raw[id] === true]));
  } catch {
    return Object.fromEntries(AGREE_LAYER_IDS.map((id) => [id, false]));
  }
}

function applyAgreeLayers(next = fpAgreeLayers) {
  fpAgreeLayers = Object.fromEntries(AGREE_LAYER_IDS.map((id) => [id, next[id] === true]));
  localStorage.setItem(FP_AGREE_KEY, JSON.stringify(fpAgreeLayers));
  for (const box of document.querySelectorAll('[data-agree-layer]')) box.checked = fpAgreeLayers[box.dataset.agreeLayer];
  const summary = document.querySelector('#fp-agree-layers > summary');
  if (summary) {
    const on = AGREE_LAYER_IDS.filter((id) => fpAgreeLayers[id]);
    summary.textContent = on.length ? `Agree ${on.join('')}` : 'Agree';
  }
  scheduleDraw();
}

function agreeConfig(box, tick) {
  let override = {};
  try {
    override = JSON.parse(localStorage.getItem(FP_AGREE_CONFIG_KEY) || '{}') || {};
  } catch {
    override = {};
  }
  const disagreement = { boxSize: box, tickSize: tick };
  try {
    return resolveAgreementConfig({ ...override, disagreement });
  } catch (err) {
    console.warn(`Ignoring ${FP_AGREE_CONFIG_KEY}:`, err?.message ?? err);
    return resolveAgreementConfig({ disagreement });
  }
}

let fpColsPerRow = readFpCols();
let fpFlowLookback = readFpFlowLookback();

function applyFpCols(cols = fpColsPerRow) {
  const n = Math.min(FP_COLS_MAX, Math.max(FP_COLS_MIN, Math.round(Number(cols)) || 1));
  fpColsPerRow = n;
  localStorage.setItem(FP_COLS_KEY, String(n));
  const grid = document.getElementById('fp-grid');
  if (grid) grid.style.setProperty('--fp-cols', String(n));
  const select = document.getElementById('fp-cols-select');
  if (select && select.value !== String(n)) select.value = String(n);
  resizeAllFpViews();
}

function applyFpFlowLookback(n = fpFlowLookback) {
  const rounded = Math.round(Number(n));
  fpFlowLookback = FP_FLOW_LOOKBACK_OPTIONS.includes(rounded)
    ? rounded
    : FP_FLOW_LOOKBACK_DEFAULT;
  localStorage.setItem(FP_FLOW_LOOKBACK_KEY, String(fpFlowLookback));
  const select = document.getElementById('fp-flow-lookback-select');
  if (select && select.value !== String(fpFlowLookback)) select.value = String(fpFlowLookback);
  for (const el of document.querySelectorAll('[data-fp-flow8]')) {
    if (!el.textContent || el.textContent.includes('—') || el.textContent.includes('no flow')) {
      el.textContent = `Last ${fpFlowLookback} · —`;
    }
  }
  for (const sym of fpViews.keys()) drawFootprint(sym);
}
/** Current in-progress 1m bar per `symbol_exchange_1`, pushed by the server. */
const footprintStore = {};
/** Persisted bars from /api/footprint, already rolled up to the active timeframe. */
const fpHistoryStore = {};
/** Pattern markers keyed by historyKey(symbol, tf, exchange). */
const fpPatternStore = {};
const fpKlineSeed = {};
let fpKlineReq = 0;
let fpHistoryReq = 0;
let fpHistoryEnabled = false;
const fpHistoryLiveFrom = {};
let fpRetentionDays = 30;
/**
 * Closed candles to keep on screen / seed from klines.
 * One exchange kline page is ~1500 bars (~5 days on 5m), so we page for longer windows.
 */
const CANDLE_HISTORY_DAYS = 30;

function candleCountForDays(tfMinutes, days = CANDLE_HISTORY_DAYS) {
  const tf = Math.max(1, Number(tfMinutes) || 1);
  return Math.ceil((days * 24 * 60) / tf) + 2;
}

function historySpanDays(hist) {
  if (!hist || hist.size < 2) return 0;
  let min = Infinity;
  let max = -Infinity;
  for (const t of hist.keys()) {
    if (t < min) min = t;
    if (t > max) max = t;
  }
  if (!Number.isFinite(min) || max <= min) return 0;
  return (max - min) / 86400;
}
let fpLiveSocket = null;
let fpLastLiveMinuteBySymbol = {};
/** @type {Map<string, { canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, panBars: number, livePrice: number, liveAt: number, dragging: boolean, dragX: number, card: HTMLElement }>} */
const fpViews = new Map();
let fpDrawRaf = 0;
const fpDirty = new Set();
let fpDirtyAll = false;
let fpGridBound = false;

/** Width of the resting-liquidity ladder drawn beside the newest footprint bar. */
const PASSIVE_RAIL_W = 176;
/** Cancelled/added notional per level decays with this half-life so the rail shows recent behaviour. */
const PASSIVE_DECAY_HALFLIFE_MS = 45_000;
/** @type {Map<string, { at: number, levels: Map<string, object> }>} */
const fpPassiveLedgers = new Map();
/** Live depth ladders from the `book` stream, keyed by `market_symbol`. */
const fpBooks = new Map();

function ingestOrderBook(ev) {
  const market = ev.market === 'spot' ? 'spot' : 'perp';
  if (market !== footprintMarket() || !ev.symbol) return;
  const bids = Array.isArray(ev.bids) ? ev.bids : [];
  const asks = Array.isArray(ev.asks) ? ev.asks : [];
  if (!bids.length && !asks.length) return;
  fpBooks.set(`${market}_${ev.symbol}`, { bids, asks, at: Date.now() });
  scheduleDraw(ev.symbol);
}

function orderBookFor(symbol) {
  return fpBooks.get(`${footprintMarket()}_${symbol}`) ?? null;
}

/**
 * Turns the stream of resting book marks into per-level passive accounting:
 * resting size, consumed (filled by aggression), pulled (cancelled), and added.
 * The book snapshot only carries current size and the last event, so magnitudes
 * are accumulated here from successive snapshots.
 *
 * Idempotent: redrawing with the same marks produces zero deltas.
 */
function updatePassiveLedger(symbol, marks) {
  const now = Date.now();
  let led = fpPassiveLedgers.get(symbol);
  if (!led) {
    led = { at: now, levels: new Map() };
    fpPassiveLedgers.set(symbol, led);
  }
  const decay = Math.pow(0.5, Math.max(0, now - led.at) / PASSIVE_DECAY_HALFLIFE_MS);
  led.at = now;
  for (const lv of led.levels.values()) {
    lv.cancelBid *= decay;
    lv.cancelAsk *= decay;
    lv.consumeBid *= decay;
    lv.consumeAsk *= decay;
    lv.addBid *= decay;
    lv.addAsk *= decay;
    lv.live = false;
  }

  for (const mark of marks) {
    const price = Number(mark.price);
    if (!Number.isFinite(price)) continue;
    const key = price.toFixed(6);
    let lv = led.levels.get(key);
    if (!lv) {
      lv = {
        price, bid: 0, ask: 0,
        cancelBid: 0, cancelAsk: 0,
        consumeBid: 0, consumeAsk: 0,
        addBid: 0, addAsk: 0,
        event: 'NONE', live: false,
      };
      led.levels.set(key, lv);
    }
    const event = String(mark.event ?? '');
    const restingBid = Number(mark.restingBid) || 0;
    const restingAsk = Number(mark.restingAsk) || 0;
    const dBid = restingBid - lv.bid;
    const dAsk = restingAsk - lv.ask;
    if (dBid > 0) lv.addBid += dBid;
    else if (dBid < 0) {
      const drop = -dBid;
      if (event === 'CONSUME_BID') lv.consumeBid += drop;
      else lv.cancelBid += drop;
    }
    if (dAsk > 0) lv.addAsk += dAsk;
    else if (dAsk < 0) {
      const drop = -dAsk;
      if (event === 'CONSUME_ASK') lv.consumeAsk += drop;
      else lv.cancelAsk += drop;
    }
    lv.bid = restingBid;
    lv.ask = restingAsk;
    lv.event = event;
    lv.live = restingBid > 0 || restingAsk > 0;
  }

  for (const [key, lv] of led.levels) {
    const residue = lv.cancelBid + lv.cancelAsk + lv.consumeBid + lv.consumeAsk + lv.addBid + lv.addAsk;
    if (!lv.live && residue < 1) led.levels.delete(key);
  }
  return led;
}

/** Rolls the ledger up to the chart's display bucket so rows line up with footprint rows. */
function bucketPassiveLedger(led, bucket) {
  const out = new Map();
  for (const lv of led.levels.values()) {
    const p = priceToTick(lv.price, bucket);
    const key = p.toFixed(8);
    let row = out.get(key);
    if (!row) {
      row = {
        price: p, bid: 0, ask: 0,
        cancelBid: 0, cancelAsk: 0,
        consumeBid: 0, consumeAsk: 0,
        addBid: 0, addAsk: 0,
      };
      out.set(key, row);
    }
    row.bid += lv.bid;
    row.ask += lv.ask;
    row.cancelBid += lv.cancelBid;
    row.cancelAsk += lv.cancelAsk;
    row.consumeBid += lv.consumeBid;
    row.consumeAsk += lv.consumeAsk;
    row.addBid += lv.addBid;
    row.addAsk += lv.addAsk;
  }
  return [...out.values()];
}

/** Live-bar totals from the passive ledger: consumed vs pulled. */
function passiveLedgerTotals(symbol) {
  const led = fpPassiveLedgers.get(symbol);
  if (!led) return { consumeBid: 0, consumeAsk: 0, cancelBid: 0, cancelAsk: 0 };
  let consumeBid = 0;
  let consumeAsk = 0;
  let cancelBid = 0;
  let cancelAsk = 0;
  for (const lv of led.levels.values()) {
    consumeBid += lv.consumeBid || 0;
    consumeAsk += lv.consumeAsk || 0;
    cancelBid += lv.cancelBid || 0;
    cancelAsk += lv.cancelAsk || 0;
  }
  return { consumeBid, consumeAsk, cancelBid, cancelAsk };
}

function visibleCoins() {
  const coins = config?.coins ?? [];
  if (isSpotView()) return coins.filter((c) => c.venue !== 'equity');
  return coins;
}

function selectedFootprintCoins() {
  return visibleCoins();
}

function syncFootprintSymbolPicker() {
  const select = document.getElementById('chart-symbol-select');
  if (!select) return;
  const coins = visibleCoins();
  select.innerHTML = coins
    .map((coin) => `<option value="${coin.symbol}"${coin.symbol === selectedSymbol ? ' selected' : ''}>${coin.label}</option>`)
    .join('');
  select.disabled = coins.length < 2;
}

function noteLivePrice(symbol, price) {
  if (!Number.isFinite(price) || price <= 0) return;
  const view = fpViews.get(symbol);
  if (view) {
    view.livePrice = price;
    view.liveAt = Date.now();
  }
}

function latestLivePrice(symbol, fallback) {
  const view = fpViews.get(symbol);
  if (view?.livePrice > 0 && Date.now() - view.liveAt < 90_000) return view.livePrice;
  return fallback;
}

function fpLayout(cssWidth) {
  const leftPad = 8;
  const priceAxisWidth = 70;
  const candleW = 6;
  const cellW = 88;
  const gap = 6;
  // Resting book ladder sits between the newest bar and the price axis. It is
  // dropped on narrow charts so the footprint itself always keeps its columns.
  const railW = cssWidth >= 360 ? (cssWidth >= 720 ? PASSIVE_RAIL_W : 148) : 0;
  const barWidth = candleW + cellW;
  const stride = barWidth + gap;
  const availW = Math.max(1, cssWidth - priceAxisWidth - railW - leftPad);
  const visibleBars = Math.max(1, Math.floor(availW / stride));
  return { leftPad, priceAxisWidth, railW, candleW, cellW, barWidth, gap, stride, visibleBars };
}

function clampFpPan(view, storeSize, cssWidth) {
  const { visibleBars } = fpLayout(cssWidth);
  const maxPan = Math.max(0, storeSize - visibleBars);
  view.panBars = Math.max(0, Math.min(view.panBars, maxPan));
  return maxPan;
}

function cssChartWidth(view) {
  if (!view?.canvas) return 0;
  return view.canvas.width / devicePixelRatio;
}

function scheduleDraw(symbol) {
  if (symbol) fpDirty.add(symbol);
  else fpDirtyAll = true;
  if (fpDrawRaf) return;
  fpDrawRaf = requestAnimationFrame(() => {
    fpDrawRaf = 0;
    if (fpDirtyAll) {
      for (const sym of fpViews.keys()) drawFootprint(sym);
      fpDirty.clear();
      fpDirtyAll = false;
      return;
    }
    for (const sym of fpDirty) drawFootprint(sym);
    fpDirty.clear();
  });
}

function snapChartToLive() {
  for (const view of fpViews.values()) view.panBars = 0;
  scheduleDraw();
}

function fpBaseBottomPad(mode = fpDeltaProgressMode) {
  if (mode === 'OFF') return 220;
  if (mode === 'EFFORT_RESPONSE') return 320;
  return 286;
}

function fpBottomPad(mode = fpDeltaProgressMode, dis = fpDisMode, ctxMode = fpCtxMode) {
  return fpBaseBottomPad(mode) + (dis === 'OFF' ? 0 : DIS_FOOT_H) + (ctxMode === 'ON' ? CTX_FOOT_H : 0);
}

function mountCanvas(canvas, cssW, cssH) {
  const w = Math.max(1, cssW);
  const h = Math.max(1, cssH);
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const bw = Math.max(1, Math.round(w * devicePixelRatio));
  const bh = Math.max(1, Math.round(h * devicePixelRatio));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  return ctx;
}

function resizeFpView(symbol) {
  const view = fpViews.get(symbol);
  const host = view?.canvas?.parentElement;
  if (!host) return;
  const w = Math.max(1, Math.floor(host.clientWidth));
  const h = Math.max(1, Math.floor(host.clientHeight));
  view.ctx = mountCanvas(view.canvas, w, h);
  if (view.hoverCanvas) view.hoverCtx = mountCanvas(view.hoverCanvas, w, h);
  const foot = view.footCanvas;
  const footPane = view.footPane;
  if (foot && footPane?.classList.contains('is-open')) {
    if (view.timeCanvas) view.timeCtx = mountCanvas(view.timeCanvas, w, 22);
    view.footCtx = mountCanvas(foot, w, fpBottomPad() + 8);
  }
}

function fpGridScrollable() {
  const grid = document.getElementById('fp-grid');
  return !!grid && grid.scrollHeight > grid.clientHeight + 1;
}

function syncFpRowHeight() {
  const grid = document.getElementById('fp-grid');
  if (!grid) return;
  const rows = Math.ceil(fpViews.size / Math.max(1, fpColsPerRow));
  const pad = 8;
  const h = rows > 1 ? Math.max(320, grid.clientHeight - pad) : 0;
  grid.style.setProperty('--fp-row-min', `${h}px`);
}

function resizeAllFpViews() {
  syncFpRowHeight();
  for (const symbol of fpViews.keys()) resizeFpView(symbol);
  scheduleDraw();
}

function bindFpCanvas(symbol, canvas, { pan = true, scrollHost = null } = {}) {
  canvas.addEventListener('wheel', (e) => {
    const vertical = !e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX);
    const hostScrolls = scrollHost && scrollHost.scrollHeight > scrollHost.clientHeight + 1;
    if (vertical && (hostScrolls || fpGridScrollable())) return;
    e.preventDefault();
    e.stopPropagation();
    const view = fpViews.get(symbol);
    if (!view) return;
    const W = cssChartWidth(view);
    const bars = footprintBars(symbol);
    const { stride } = fpLayout(W);
    view.panBars += (e.deltaX + e.deltaY) / stride;
    clampFpPan(view, bars.length, W);
    scheduleDraw(symbol);
  }, { passive: false });

  if (pan) {
    canvas.addEventListener('pointerdown', (e) => {
      const view = fpViews.get(symbol);
      if (!view) return;
      view.dragging = true;
      view.dragX = e.clientX;
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener('pointermove', (e) => {
      const view = fpViews.get(symbol);
      if (!view?.dragging) return;
      const W = cssChartWidth(view);
      const bars = footprintBars(symbol);
      const { stride } = fpLayout(W);
      view.panBars += (e.clientX - view.dragX) / zoomOf(canvas) / stride;
      view.dragX = e.clientX;
      clampFpPan(view, bars.length, W);
      scheduleDraw(symbol);
    });
    const endDrag = () => {
      const view = fpViews.get(symbol);
      if (!view) return;
      view.dragging = false;
      canvas.style.cursor = 'grab';
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
  }
  canvas.addEventListener('pointermove', (e) => {
    updatePriceHover(symbol, e);
    const view = fpViews.get(symbol);
    if (!view || view.dragging) return;
    showPatternTip(symbol, e);
  });
  canvas.addEventListener('pointerleave', (e) => {
    hidePatternTip(symbol);
    if (e.currentTarget === fpViews.get(symbol)?.canvas) clearPriceHover(symbol);
  });
}

function buildFpGrid() {
  const grid = document.getElementById('fp-grid');
  if (!grid) return;
  const coins = selectedFootprintCoins();
  fpViews.clear();
  grid.innerHTML = '';
  applyFpCols(fpColsPerRow);
  for (const coin of coins) {
    const card = document.createElement('section');
    card.className = 'fp-card';
    card.dataset.symbol = coin.symbol;
    card.id = `fp-card-${coin.symbol}`;
    card.innerHTML = `
      <header class="fp-card-head">
        <span class="fp-card-title">${coin.label}</span>
        <span class="fp-card-meta" data-fp-meta>—</span>
      </header>
      <div class="fp-card-flow8" data-fp-flow8 title="">Last ${fpFlowLookback} · —</div>
      <div class="fp-card-canvas"></div>
      <div class="fp-card-foot" data-fp-foot></div>
      <div class="fp-pattern-tip hidden" data-fp-pattern-tip></div>
    `;
    const host = card.querySelector('.fp-card-canvas');
    const canvas = document.createElement('canvas');
    const hoverCanvas = document.createElement('canvas');
    hoverCanvas.className = 'fp-price-hover';
    host.append(canvas, hoverCanvas);
    const footHost = card.querySelector('[data-fp-foot]');
    const footScroll = document.createElement('div');
    footScroll.className = 'fp-card-foot-scroll';
    const timeCanvas = document.createElement('canvas');
    timeCanvas.className = 'fp-time-axis';
    const footCanvas = document.createElement('canvas');
    footScroll.append(timeCanvas, footCanvas);
    footHost.appendChild(footScroll);
    grid.appendChild(card);
    fpViews.set(coin.symbol, {
      canvas,
      ctx: canvas.getContext('2d'),
      hoverCanvas,
      hoverCtx: hoverCanvas.getContext('2d'),
      hoverY: null,
      priceScale: null,
      footPane: footHost,
      footScroll,
      timeCanvas,
      timeCtx: timeCanvas.getContext('2d'),
      footCanvas,
      footCtx: footCanvas.getContext('2d'),
      footHits: [],
      panBars: 0,
      livePrice: 0,
      liveAt: 0,
      dragging: false,
      dragX: 0,
      card,
      patternHits: [],
      microHits: [],
    });
    bindFpCanvas(coin.symbol, canvas);
    bindFpCanvas(coin.symbol, timeCanvas, { pan: true, scrollHost: footScroll });
    bindFpCanvas(coin.symbol, footCanvas, { pan: false, scrollHost: footScroll });
    card.addEventListener('pointerdown', () => focusFootprintSymbol(coin.symbol));
  }
  syncFootprintSymbolPicker();
  syncFootprintFocus();
  $('symbol-label').textContent = coins.length
    ? coins.map((c) => c.label).join(' · ')
    : '—';
  resizeAllFpViews();
  requestAnimationFrame(resizeAllFpViews);
}

function focusFootprintSymbol(symbol) {
  if (!symbol || selectedSymbol === symbol) return;
  if (!visibleCoins().some((c) => c.symbol === symbol)) return;
  selectedSymbol = symbol;
  syncFootprintSymbolPicker();
  syncFootprintFocus();
  subscribeFootprint();
  scheduleDraw(symbol);
}

function syncFootprintFocus() {
  for (const [symbol, view] of fpViews) {
    view.card?.classList.toggle('focus', symbol === selectedSymbol);
  }
}

function initChart() {
  if (!fpGridBound) {
    fpGridBound = true;
    window.addEventListener('resize', resizeAllFpViews);
    document.getElementById('chart-tf-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ctf]');
      if (!btn) return;
      chartTfMinutes = Number(btn.dataset.ctf);
      document.querySelectorAll('#chart-tf-tabs .chart-tf-tab').forEach((b) => b.classList.toggle('active', b === btn));
      snapChartToLive();
      seedFootprintKlines();
    });
    document.getElementById('chart-ex-tabs')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ex]');
      if (!btn || btn.disabled) return;
      selectedExchange = btn.dataset.ex;
      syncExchangeTabs();
      snapChartToLive();
      seedFootprintKlines();
      subscribeFootprint();
    });
    document.getElementById('chart-live-btn')?.addEventListener('click', snapChartToLive);
    document.getElementById('chart-symbol-select')?.addEventListener('change', (e) => {
      const symbol = e.target.value;
      if (!visibleCoins().some((c) => c.symbol === symbol)) return;
      focusFootprintSymbol(symbol);
    });
    document.getElementById('ui-zoom-select')?.addEventListener('change', (e) => {
      applyUiZoom(e.target.value);
      resizeAllFpViews();
    });
    document.getElementById('fp-sterm-select')?.addEventListener('change', (e) => {
      applyStermMode(e.target.value);
    });
    applyStermMode();
    document.getElementById('fp-dis-select')?.addEventListener('change', (e) => {
      applyDisMode(e.target.value);
    });
    applyDisMode();
    document.getElementById('fp-ctx-select')?.addEventListener('change', (e) => {
      applyCtxMode(e.target.value);
    });
    applyCtxMode();
    for (const box of document.querySelectorAll('[data-agree-layer]')) {
      box.addEventListener('change', () => applyAgreeLayers({ ...fpAgreeLayers, [box.dataset.agreeLayer]: box.checked }));
    }
    applyAgreeLayers();
    document.getElementById('fp-cols-select')?.addEventListener('change', (e) => {
      applyFpCols(e.target.value);
    });
    document.getElementById('fp-flow-lookback-select')?.addEventListener('change', (e) => {
      applyFpFlowLookback(e.target.value);
    });
    document.getElementById('fp-delta-progress-select')?.addEventListener('change', (e) => {
      applyDeltaProgressMode(e.target.value);
    });
    applyFpFlowLookback(fpFlowLookback);
    applyDeltaProgressMode(fpDeltaProgressMode);
  }
  buildFpGrid();
}

function getFootprintStore(symbol, tf = chartTfMinutes, exchange = 'binance') {
  const key = `${footprintMarket()}_${symbol}_${exchange}_${tf}`;
  if (!footprintStore[key]) footprintStore[key] = new Map();
  return footprintStore[key];
}

function historyKey(symbol, tf, exchange) {
  return `${footprintMarket()}_${symbol}_${exchange}_${tf}`;
}

function getFpHistory(symbol = selectedSymbol, tf = chartTfMinutes, exchange = selectedExchange) {
  return fpHistoryStore[historyKey(symbol, tf, exchange)] ?? new Map();
}

function getFpKlineSeed(symbol, tf = chartTfMinutes, exchange = klineExchange()) {
  const key = `${footprintMarket()}_${symbol}_${exchange}_${tf}`;
  if (!fpKlineSeed[key]) fpKlineSeed[key] = new Map();
  return fpKlineSeed[key];
}

function cloneFpBar(bar) {
  const levels = new Map();
  for (const [k, v] of bar.levels.entries()) {
    levels.set(k, { price: v.price, buy: v.buy, sell: v.sell });
  }
  return {
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    closeTime: bar.closeTime ?? bar.time,
    totalBuy: bar.totalBuy,
    totalSell: bar.totalSell,
    buyTrades: bar.buyTrades ?? 0,
    sellTrades: bar.sellTrades ?? 0,
    largestBuy: bar.largestBuy ?? 0,
    largestSell: bar.largestSell ?? 0,
    hasFootprint: bar.hasFootprint,
    flowQuality: bar.flowQuality,
    flowSource: bar.flowSource,
    levels,
  };
}

function fpKlineInterval(tf = chartTfMinutes) {
  if (tf === 1440) return '1d';
  if (tf === 240) return '4h';
  if (tf === 120) return '2h';
  if (tf === 60) return '1h';
  if (tf === 45) return '15m';
  return `${tf}m`;
}

function wireBarToFp(w) {
  const levels = new Map();
  for (const [price, buy, sell] of w.lv ?? []) {
    levels.set(price.toFixed(6), { price, buy, sell });
  }
  return {
    time: w.t,
    open: w.o,
    high: w.h,
    low: w.l,
    close: w.c,
    totalBuy: w.tb ?? 0,
    totalSell: w.ts ?? 0,
    buyTrades: w.bt ?? 0,
    sellTrades: w.st ?? 0,
    largestBuy: w.lb ?? 0,
    largestSell: w.ls ?? 0,
    levels,
  };
}

/**
 * Run async work over items with a hard concurrency cap.
 * Avoids bursting 2×N requests when the grid has many coins.
 */
async function mapPool(items, concurrency, worker) {
  const list = [...items];
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(concurrency, list.length || 1)) }, async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      await worker(list[idx], idx);
    }
  });
  await Promise.all(runners);
}

/**
 * Loads stored footprint history for every visible symbol/timeframe.
 * Caps parallel fetches, then only pulls klines for charts still short on history.
 */
async function loadFootprintHistory() {
  const tf = chartTfMinutes;
  const exchange = selectedExchange;
  const market = footprintMarket();
  const req = ++fpHistoryReq;
  const coins = selectedFootprintCoins();
  let enabled = fpHistoryEnabled;

  await mapPool(coins, 4, async (coin) => {
    if (req !== fpHistoryReq) return;
    try {
      const params = new URLSearchParams({
        symbol: coin.symbol,
        exchange,
        tf: String(tf),
        limit: String(Math.min(20_000, candleCountForDays(tf, Math.min(fpRetentionDays || CANDLE_HISTORY_DAYS, CANDLE_HISTORY_DAYS)))),
        days: String(Math.min(fpRetentionDays || CANDLE_HISTORY_DAYS, CANDLE_HISTORY_DAYS)),
        market,
      });
      const data = await fetch(`/api/footprint?${params}`).then((r) => r.json());
      if (req !== fpHistoryReq) return;
      if (!data?.enabled) {
        enabled = false;
        return;
      }
      enabled = true;
      const map = new Map();
      for (const w of data.bars ?? []) map.set(w.t, wireBarToFp(w));
      const hKey = historyKey(coin.symbol, tf, exchange);
      fpHistoryStore[hKey] = map;
      if (Number.isFinite(data.liveFrom)) fpHistoryLiveFrom[hKey] = data.liveFrom;
      fpPatternStore[historyKey(coin.symbol, tf, exchange)] = {
        currentLabel: data.patterns?.currentLabel ?? null,
        primary: data.patterns?.primary ?? null,
        currentPattern: data.patterns?.currentPattern ?? null,
        nextState: data.patterns?.nextState ?? null,
        markers: data.patterns?.markers ?? [],
      };
      scheduleDraw(coin.symbol);
      void refreshPatternMarkers(coin.symbol, true);
    } catch {
      /* keep whatever history we already had */
    }
  });

  if (req !== fpHistoryReq) return;
  fpHistoryEnabled = enabled;
}

function seedFootprintKlines() {
  void (async () => {
    if (fpHistoryEnabled) await loadFootprintHistory();
    await seedFromKlines();
  })();
}

async function seedFromKlines() {
  const tf = chartTfMinutes;
  const exchange = klineExchange();
  const market = footprintMarket();
  // 1m stays live-only (aggregator). 5m+ backfill from venue klines (Vercel /api/klines proxy).
  if (tf < 5) {
    scheduleDraw();
    return;
  }
  const req = ++fpKlineReq;
  // Postgres history wins when it already covers the window. Otherwise klines fill the chart window.
  const minSeedDays = Math.max(5, CANDLE_HISTORY_DAYS - 2);
  const coins = selectedFootprintCoins().filter((coin) => {
    const hist = getFpHistory(coin.symbol, tf, selectedExchange);
    return historySpanDays(hist) < minSeedDays;
  });
  if (!coins.length) {
    scheduleDraw();
    return;
  }

  await mapPool(coins, 3, async (coin) => {
    if (req !== fpKlineReq || tf !== chartTfMinutes || klineExchange() !== exchange) return;
    try {
      const sourceTf = tf === 45 ? 15 : tf;
      const limit = Math.min(20_000, candleCountForDays(sourceTf));
      const res = await fetch(
        `/api/klines?symbol=${encodeURIComponent(coin.symbol)}&interval=${fpKlineInterval(tf)}&exchange=${encodeURIComponent(exchange)}&market=${encodeURIComponent(market)}&limit=${limit}`,
      );
      if (!res.ok) {
        console.warn('[backfill] /api/klines', res.status, coin.symbol);
        return;
      }
      const rows = await res.json();
      if (req !== fpKlineReq || tf !== chartTfMinutes || klineExchange() !== exchange) return;
      if (!Array.isArray(rows) || !rows.length) {
        console.warn('[backfill] empty klines', coin.symbol);
        return;
      }
      // /api/klines (venues.ts): [t,o,h,l,c,vol,quote,takerBuyBase]
      let candles = rows
        .map((k) => ({
          time: Math.floor(Number(k[0]) / 1000),
          open: Number(k[1]),
          high: Number(k[2]),
          low: Number(k[3]),
          close: Number(k[4]),
          volume: Number(k[5] ?? 0),
          quote: Number(k[6] ?? 0),
          takerBuy: Number(k[7] ?? NaN),
        }))
        .filter((c) => Number.isFinite(c.time) && Number.isFinite(c.open) && Number.isFinite(c.close));
      if (tf === 45) candles = aggregateToMinutes(candles, 45);
      const seed = getFpKlineSeed(coin.symbol, tf, exchange);
      seed.clear();
      for (const c of candles) {
        const bar = {
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          levels: new Map(),
          totalBuy: 0,
          totalSell: 0,
        };
        fillKlineProxyLevels(bar, c.volume, c.quote, c.takerBuy);
        seed.set(c.time, bar);
      }
      scheduleDraw(coin.symbol);
      void refreshPatternMarkers(coin.symbol, true);
    } catch (err) {
      console.warn('[backfill] failed', coin.symbol, err);
    }
  });
}

function aggregateToMinutes(candles, minutes) {
  const bucket = minutes * 60;
  const out = new Map();
  for (const c of candles) {
    const t = c.time - (c.time % bucket);
    let row = out.get(t);
    if (!row) {
      out.set(t, { ...c, time: t });
      continue;
    }
    row.high = Math.max(row.high, c.high);
    row.low = Math.min(row.low, c.low);
    row.close = c.close;
    row.volume = (row.volume || 0) + (c.volume || 0);
    row.quote = (row.quote || 0) + (c.quote || 0);
    if (Number.isFinite(row.takerBuy) && Number.isFinite(c.takerBuy)) row.takerBuy += c.takerBuy;
    else row.takerBuy = NaN;
  }
  return [...out.values()].sort((a, b) => a.time - b.time);
}

function klineQuoteUsd(volume, quote, high, low, close) {
  const typical = (high + low + close) / 3;
  if (Number.isFinite(quote) && quote > 0) return quote;
  if (!Number.isFinite(volume) || volume <= 0 || !Number.isFinite(typical) || typical <= 0) return 0;
  return volume * typical;
}

/**
 * Kline backfill for OHLC shell + optional aggressor split.
 * Uses Binance taker-buy base when present (PARTIAL).
 * Never invents buy/sell from candle color — that is not true CVD.
 */
function fillKlineProxyLevels(bar, volume, quote, takerBuy) {
  const usd = klineQuoteUsd(volume, quote, bar.high, bar.low, bar.close);
  bar.levels = new Map();
  bar.totalBuy = 0;
  bar.totalSell = 0;
  bar.hasFootprint = false;
  bar.flowSource = 'KLINE';

  if (usd <= 0) {
    bar.flowQuality = 'UNAVAILABLE';
    return bar;
  }

  const hasTaker =
    Number.isFinite(takerBuy) && takerBuy >= 0 && Number.isFinite(volume) && volume > 0;
  if (!hasTaker) {
    bar.flowQuality = 'UNAVAILABLE';
    return bar;
  }

  const buyFrac = Math.min(0.95, Math.max(0.05, takerBuy / volume));
  // Split quote notional by taker-buy base fraction (same units on both sides).
  const buyUsd = usd * buyFrac;
  const sellUsd = usd - buyUsd;
  const tick = tickSize((bar.high + bar.low) / 2);
  let lo = priceToTick(bar.low, tick);
  let hi = priceToTick(bar.high, tick);
  if (hi < lo) {
    const swap = lo;
    lo = hi;
    hi = swap;
  }
  const n = Math.max(1, Math.round((hi - lo) / tick) + 1);
  const step = n <= 14 ? tick : tick * Math.max(1, Math.ceil(n / 14));
  const prices = [];
  for (let p = lo; p <= hi + step * 0.001; p += step) {
    prices.push(priceToTick(p, step));
  }
  if (!prices.length) prices.push(priceToTick(bar.close, tick));
  const peak = priceToTick(bar.close, step);
  const span = Math.max(hi - lo, step);
  const weights = prices.map((p) => Math.max(0.12, 1 - Math.abs(p - peak) / span));
  const wsum = weights.reduce((a, b) => a + b, 0) || 1;
  bar.totalBuy = buyUsd;
  bar.totalSell = sellUsd;
  bar.flowQuality = 'PARTIAL';
  bar.flowSource = 'KLINE_TAKER_BUY';
  prices.forEach((p, i) => {
    const w = weights[i] / wsum;
    bar.levels.set(p.toFixed(6), { price: p, buy: buyUsd * w, sell: sellUsd * w });
  });
  return bar;
}

function levelCoverage(bar) {
  if (!bar.levels?.size) return 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const lv of bar.levels.values()) {
    if ((lv.buy + lv.sell) <= 0) continue;
    if (lv.price < lo) lo = lv.price;
    if (lv.price > hi) hi = lv.price;
  }
  if (!Number.isFinite(lo)) return 0;
  return (hi - lo) / Math.max(bar.high - bar.low, 1e-9);
}

function mergeFootprintBar(target, src) {
  target.high = Math.max(target.high, src.high);
  target.low = Math.min(target.low, src.low);
  const srcT = src.closeTime ?? src.time ?? 0;
  const tgtT = target.closeTime ?? target.time ?? 0;
  if (srcT >= tgtT) {
    target.close = src.close;
    target.closeTime = srcT;
  }
  target.totalBuy += src.totalBuy;
  target.totalSell += src.totalSell;
  target.buyTrades = (target.buyTrades ?? 0) + (src.buyTrades ?? 0);
  target.sellTrades = (target.sellTrades ?? 0) + (src.sellTrades ?? 0);
  target.largestBuy = Math.max(target.largestBuy ?? 0, src.largestBuy ?? 0);
  target.largestSell = Math.max(target.largestSell ?? 0, src.largestSell ?? 0);
  for (const lv of src.levels.values()) {
    const k = lv.price.toFixed(6);
    if (!target.levels.has(k)) target.levels.set(k, { price: lv.price, buy: 0, sell: 0 });
    const d = target.levels.get(k);
    d.buy += lv.buy;
    d.sell += lv.sell;
  }
}

function aggregateFrom1m(symbol, tfMinutes, minTime = 0) {
  const venues = selectedExchange === 'all' ? activeExchanges() : [selectedExchange];
  const out = new Map();
  const bucket = tfMinutes * 60;
  for (const ex of venues) {
    for (const bar of getFootprintStore(symbol, 1, ex).values()) {
      if (bar.time < minTime) continue;
      const t = bar.time - (bar.time % bucket);
      if (!out.has(t)) {
        out.set(t, {
          time: t,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          levels: new Map(),
          totalBuy: 0,
          totalSell: 0,
          buyTrades: 0,
          sellTrades: 0,
          largestBuy: 0,
          largestSell: 0,
        });
      }
      mergeFootprintBar(out.get(t), bar);
    }
  }
  return out;
}

function live1mStore(symbol) {
  if (selectedExchange !== 'all') return getFootprintStore(symbol, 1, selectedExchange);
  const venues = activeExchanges();
  if (venues.length === 1) return getFootprintStore(symbol, 1, venues[0]);
  const out = new Map();
  for (const ex of venues) {
    for (const bar of getFootprintStore(symbol, 1, ex).values()) {
      if (!out.has(bar.time)) out.set(bar.time, cloneFpBar(bar));
      else mergeFootprintBar(out.get(bar.time), bar);
    }
  }
  return out;
}

function footprintBars(symbol = selectedSymbol, tf = chartTfMinutes) {
  const live = tf === 1 ? live1mStore(symbol) : aggregateFrom1m(symbol, tf);
  const hist = fpHistoryEnabled ? getFpHistory(symbol, tf, selectedExchange) : new Map();
  const kline = tf >= 5 ? getFpKlineSeed(symbol, tf) : new Map();
  if (hist.size === 0 && kline.size === 0 && live.size === 0) return [];

  const liveOpenT = fpCandleTime(Date.now(), tf);
  const out = new Map();
  for (const bar of hist.values()) out.set(bar.time, cloneFpBar(bar));
  // History already rolled up every closed minute. Only minutes at or after
  // its cutoff are still ours to add, so the open candle keeps stacking
  // without counting those minutes twice.
  const hKey = historyKey(symbol, tf, selectedExchange);
  const addFrom = fpHistoryEnabled && Number.isFinite(fpHistoryLiveFrom[hKey]) ? fpHistoryLiveFrom[hKey] : 0;
  const liveAdd = tf === 1
    ? [...live.values()].filter((bar) => bar.time >= addFrom)
    : [...aggregateFrom1m(symbol, tf, addFrom).values()];
  for (const bar of live.values()) {
    if (bar.time === liveOpenT) continue;
    if (!out.has(bar.time)) out.set(bar.time, cloneFpBar(bar));
  }
  for (const bar of liveAdd) {
    if (bar.time !== liveOpenT) continue;
    if ((bar.totalBuy + bar.totalSell) <= 0) continue;
    if (!out.has(bar.time)) out.set(bar.time, cloneFpBar(bar));
    else mergeFootprintBar(out.get(bar.time), bar);
  }
  for (const k of kline.values()) {
    const existing = out.get(k.time);
    if (!existing) {
      out.set(k.time, cloneFpBar(k));
      continue;
    }
    // Open candle footprint comes from live 1m — do not inject kline proxy into it.
    if (k.time === liveOpenT) continue;
    // Closed candles: keep / restore backfill levels when coverage is thin.
    // Never inject UNAVAILABLE / fabricated kline sides into CVD.
    if (
      (k.totalBuy + k.totalSell) > 0 &&
      k.flowQuality !== 'UNAVAILABLE' &&
      levelCoverage(existing) < 0.5
    ) {
      for (const [key, lv] of k.levels) {
        if (!existing.levels.has(key)) {
          existing.levels.set(key, { price: lv.price, buy: lv.buy, sell: lv.sell });
          existing.totalBuy += lv.buy;
          existing.totalSell += lv.sell;
        }
      }
      if (!existing.flowQuality || existing.flowQuality === 'UNAVAILABLE') {
        existing.flowQuality = k.flowQuality ?? 'PARTIAL';
        existing.hasFootprint = false;
        existing.flowSource = k.flowSource ?? 'KLINE_TAKER_BUY';
      }
    }
  }
  return [...out.values()].sort((a, b) => a.time - b.time);
}

/** Keep the open candle and the one before it, so the stack survives each minute. */
function liveRetainFrom(newestSec, tf = chartTfMinutes) {
  const span = Math.max(60, tf * 60);
  const openT = newestSec - (newestSec % span);
  return openT - span;
}

function rememberLiveMinute(symbol, exchange, wireBar) {
  if (!wireBar || wireBar.t == null) return;
  const store = getFootprintStore(symbol, 1, exchange);
  const keepFrom = liveRetainFrom(wireBar.t);
  for (const key of [...store.keys()]) {
    if (key < keepFrom) store.delete(key);
  }
  store.set(wireBar.t, wireBarToFp(wireBar));
}

function fpCandleTime(ts, tf = chartTfMinutes) {
  const s = Math.floor(ts / 1000);
  return s - (s % (tf * 60));
}

function tickSize(price) {
  if (price >= 10000) return 10;
  if (price >= 1000) return 1;
  if (price >= 100) return 0.5;
  if (price >= 10) return 0.1;
  if (price >= 1) return 0.01;
  return 0.001;
}

function priceToTick(price, tick) {
  return Math.round(price / tick) * tick;
}

function ingestTradeToChart(trade) {
  // Server aggregator owns the live bar and pushes it over WS. The tape is
  // filtered to large prints, so building from it here would understate volume.
  if (fpLiveSocket?.readyState === WebSocket.OPEN) return;
  if (tradeMarket(trade) !== footprintMarket()) return;
  const tick = tickSize(trade.price);
  const level = priceToTick(trade.price, tick);
  const lk = level.toFixed(6);
  const store = getFootprintStore(trade.symbol, 1, tradeExchange(trade));
  const t = fpCandleTime(trade.timestamp, 1);
  if (!store.has(t)) {
    store.set(t, {
      time: t, open: trade.price, high: trade.price, low: trade.price, close: trade.price,
      levels: new Map(), totalBuy: 0, totalSell: 0,
    });
  }
  const bar = store.get(t);
  bar.high = Math.max(bar.high, trade.price);
  bar.low = Math.min(bar.low, trade.price);
  bar.close = trade.price;
  bar.closeTime = t;
  noteLivePrice(trade.symbol, trade.price);
  if (!bar.levels.has(lk)) bar.levels.set(lk, { price: level, buy: 0, sell: 0 });
  const lv = bar.levels.get(lk);
  if (trade.side === 'BUY') { lv.buy += trade.quoteValue; bar.totalBuy += trade.quoteValue; }
  else { lv.sell += trade.quoteValue; bar.totalSell += trade.quoteValue; }
  if (trade.symbol && tradeMatchesExchange(trade)) {
    scheduleDraw(trade.symbol);
  }
}

function displayBucket(high, low, chartH) {
  const raw = tickSize((high + low) / 2);
  const range = Math.max(high - low, raw);
  const maxRows = Math.max(8, Math.floor(chartH / 20));
  let bucket = raw;
  while (range / bucket > maxRows) bucket *= 2;
  return bucket;
}

function bucketBarLevels(bar, bucket) {
  const map = new Map();
  for (const lv of bar.levels.values()) {
    const p = priceToTick(lv.price, bucket);
    const k = p.toFixed(8);
    if (!map.has(k)) map.set(k, { price: p, buy: 0, sell: 0 });
    const b = map.get(k);
    b.buy += lv.buy;
    b.sell += lv.sell;
  }
  return [...map.values()];
}

function liveFlowBattle(symbol = selectedSymbol) {
  const snap = summaries[symbol];
  return snap?.windows?.[selectedTf]?.flowBattle
    ?? snap?.windows?.['10s']?.flowBattle
    ?? null;
}

function fpBarWinner(bar) {
  const delta = (bar.totalBuy ?? 0) - (bar.totalSell ?? 0);
  const mid = (bar.high + bar.low) / 2 || bar.close;
  const move = mid ? (bar.close - bar.open) / mid : 0;
  const range = bar.high - bar.low;
  const body = Math.abs(bar.close - bar.open);
  const stalled = Math.abs(move) < 0.00045 || (range > 0 && body / range < 0.3);
  if (delta > 0 && stalled) return { id: 'PASSIVE_SELLERS', short: 'P.SELL', color: '#fbbf24' };
  if (delta < 0 && stalled) return { id: 'PASSIVE_BUYERS', short: 'P.BUY', color: '#60a5fa' };
  if (delta > 0 && move > 0) return { id: 'AGGRESSIVE_BUYERS', short: 'A.BUY', color: '#22c55e' };
  if (delta < 0 && move < 0) return { id: 'AGGRESSIVE_SELLERS', short: 'A.SELL', color: '#ef4444' };
  return { id: 'BALANCED', short: '', color: '#8b949e' };
}

/** Split 0–1 weights into integers that sum to 100. */
function percentsSum100(weights) {
  const floors = weights.map((w) => Math.floor(Math.max(0, w) * 100));
  let left = 100 - floors.reduce((sum, n) => sum + n, 0);
  const order = weights
    .map((w, i) => ({ i, frac: Math.max(0, w) * 100 - floors[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < left; k++) floors[order[k].i] += 1;
  return floors;
}

/**
 * Four readings per candle, summing to 100%.
 * Buy volume that lifted the close is asks consumed; buy volume that did not is buyers absorbed.
 * Sell volume that pushed the close down is bids consumed; sell volume that did not is sellers absorbed.
 * The largest share is marked strong.
 */
function barBattlePercents(bar) {
  const buy = bar.totalBuy ?? 0;
  const sell = bar.totalSell ?? 0;
  const vol = buy + sell;
  if (vol <= 0) return null;
  const range = bar.high - bar.low;
  const closePos = range > 0 ? Math.min(1, Math.max(0, (bar.close - bar.low) / range)) : 0.5;
  const buyShare = buy / vol;
  const sellShare = sell / vol;
  const rows = [
    { key: 'ASKS_CONSUMED', text: 'resist con', color: '#22c55e', weight: buyShare * closePos },
    { key: 'BUY_ABSORBED', text: 'buyer abs', color: '#fbbf24', weight: buyShare * (1 - closePos) },
    { key: 'SELL_ABSORBED', text: 'seller abs', color: '#60a5fa', weight: sellShare * closePos },
    { key: 'BIDS_CONSUMED', text: 'support con', color: '#ef4444', weight: sellShare * (1 - closePos) },
  ];
  const pcts = percentsSum100(rows.map((row) => row.weight));
  let best = 0;
  for (let i = 1; i < pcts.length; i++) if (pcts[i] > pcts[best]) best = i;
  return rows.map((row, i) => ({ key: row.key, text: row.text, color: row.color, pct: pcts[i], strong: i === best && pcts[i] > 0 }));
}

const BATTLE_EVEN_GAP_PCT = 6;
const BATTLE_CLOSE_WIN = 0.55;

/**
 * Which battle dominated the candle, and who won it.
 * Upside battle = aggressive buyers vs resting asks; its power is the aggressive buy share of volume.
 * Downside battle = aggressive sellers vs resting bids; its power is the aggressive sell share.
 * Close position in the range decides the winner: a high close means buyers beat the asks
 * and bids held against sellers; a low close means the reverse.
 */
function barBattleVerdict(bar) {
  const buy = Math.max(0, bar.totalBuy ?? 0);
  const sell = Math.max(0, bar.totalSell ?? 0);
  const vol = buy + sell;
  if (vol <= 0) return null;
  const range = bar.high - bar.low;
  const closePos = range > 0 ? Math.min(1, Math.max(0, (bar.close - bar.low) / range)) : 0.5;
  const upPower = Math.round((buy / vol) * 100);
  const downPower = 100 - upPower;
  const highClose = closePos >= BATTLE_CLOSE_WIN;
  const lowClose = closePos <= 1 - BATTLE_CLOSE_WIN;
  const up = { power: upPower, outcome: highClose ? 'BUYERS_WIN' : lowClose ? 'ASKS_HOLD' : 'CONTESTED' };
  const down = { power: downPower, outcome: lowClose ? 'SELLERS_WIN' : highClose ? 'BIDS_HOLD' : 'CONTESTED' };
  const stronger = Math.abs(upPower - downPower) < BATTLE_EVEN_GAP_PCT ? 'EVEN' : upPower > downPower ? 'UP' : 'DOWN';
  return { stronger, up, down, closePos };
}

const BATTLE_OUTCOME_TEXT = {
  BUYERS_WIN: { full: 'BUYERS WIN', short: 'BUY', color: '#22c55e' },
  ASKS_HOLD: { full: 'ASKS HOLD', short: 'ASK', color: '#fbbf24' },
  SELLERS_WIN: { full: 'SELLERS WIN', short: 'SELL', color: '#ef4444' },
  BIDS_HOLD: { full: 'BIDS HOLD', short: 'BID', color: '#60a5fa' },
  CONTESTED: { full: 'CONTESTED', short: '~', color: '#94a3b8' },
};

function battleVerdictLabel(v, dense) {
  if (v.stronger === 'EVEN') {
    const split = `${v.up.power}%/${v.down.power}%`;
    return { text: dense ? split : `PAIR ${split}`, color: '#94a3b8' };
  }
  const side = v.stronger === 'UP' ? v.up : v.down;
  const out = BATTLE_OUTCOME_TEXT[side.outcome];
  const arrow = v.stronger === 'UP' ? '▲' : '▼';
  if (dense) return { text: `${arrow} ${side.power}%`, color: out.color };
  const who = out.full === 'CONTESTED' ? 'TIED' : out.full.split(' ')[0];
  return { text: `${arrow} ${side.power}% ${who}`, color: out.color };
}

function battleVerdictTip(v) {
  const word = (o) => BATTLE_OUTCOME_TEXT[o].full.toLowerCase();
  const stronger = v.stronger === 'EVEN' ? 'pair (within ' + BATTLE_EVEN_GAP_PCT + '%)' : v.stronger === 'UP' ? 'upside' : 'downside';
  return [
    `Stronger battle: ${stronger}`,
    `Upside (aggressive buys vs asks): ${v.up.power}% of volume · ${word(v.up.outcome)}`,
    `Downside (aggressive sells vs bids): ${v.down.power}% of volume · ${word(v.down.outcome)}`,
    `Close at ${Math.round(v.closePos * 100)}% of range decides the winner`,
  ].join('\n');
}

/** Runs of upside vs downside while a candle was open on this chart. Last 5 candles per chart survive a reload. */
const BATTLE_RUN_STORAGE_KEY = 'fpBattleRuns';
const BATTLE_RUN_KEEP = 5;
const battleRunStore = new Map();

function battleRunPrefix(symbol, tf, exchange) {
  return `${symbol}|${tf}|${exchange}`;
}

function battleRunKey(symbol, tf, exchange, time) {
  return `${battleRunPrefix(symbol, tf, exchange)}|${time}`;
}

function loadBattleRuns() {
  try {
    const raw = JSON.parse(localStorage.getItem(BATTLE_RUN_STORAGE_KEY) || '{}');
    for (const [prefix, rows] of Object.entries(raw)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows.slice(-BATTLE_RUN_KEEP)) {
        const time = Number(row?.time);
        if (!Number.isFinite(time)) continue;
        battleRunStore.set(`${prefix}|${time}`, {
          up: Number(row.up) || 0,
          down: Number(row.down) || 0,
          side: row.side === 'UP' || row.side === 'DOWN' ? row.side : null,
        });
      }
    }
  } catch { /* ignore a broken or blocked store */ }
}

function saveBattleRuns(symbol, tf, exchange) {
  const prefix = battleRunPrefix(symbol, tf, exchange);
  const rows = [];
  for (const [key, rec] of battleRunStore) {
    if (!key.startsWith(`${prefix}|`)) continue;
    const time = Number(key.slice(prefix.length + 1));
    if (!Number.isFinite(time)) continue;
    rows.push({ time, up: rec.up, down: rec.down, side: rec.side });
  }
  rows.sort((a, b) => a.time - b.time);
  const kept = rows.slice(-BATTLE_RUN_KEEP);
  const keepTimes = new Set(kept.map((row) => row.time));
  for (const key of [...battleRunStore.keys()]) {
    if (!key.startsWith(`${prefix}|`)) continue;
    const time = Number(key.slice(prefix.length + 1));
    if (!keepTimes.has(time)) battleRunStore.delete(key);
  }
  let all = {};
  try {
    all = JSON.parse(localStorage.getItem(BATTLE_RUN_STORAGE_KEY) || '{}');
  } catch { all = {}; }
  all[prefix] = kept;
  try {
    localStorage.setItem(BATTLE_RUN_STORAGE_KEY, JSON.stringify(all));
  } catch { /* storage full or blocked */ }
}

loadBattleRuns();

/**
 * One battle is a stretch where that side is the stronger one.
 * PAIR holds the previous side, so a dip through PAIR does not start a new battle.
 * Candles that were already closed when first seen have no path, so they stay uncounted.
 */
function noteBattleRun(symbol, bar, tf, exchange, liveTime) {
  const key = battleRunKey(symbol, tf, exchange, bar.time);
  let rec = battleRunStore.get(key);
  if (!rec && bar.time !== liveTime) return null;
  const verdict = barBattleVerdict(bar);
  const side = verdict && verdict.stronger !== 'EVEN' ? verdict.stronger : null;
  if (!rec) {
    rec = { up: 0, down: 0, side: null };
    battleRunStore.set(key, rec);
  }
  if (side && side !== rec.side) {
    if (side === 'UP') rec.up += 1;
    else rec.down += 1;
    rec.side = side;
    saveBattleRuns(symbol, tf, exchange);
  }
  return rec.up + rec.down > 0 ? rec : null;
}

/**
 * Same split as barBattlePercents, but in absolute quote notional (not %).
 * Asks/Bids = consumption that moved price; Buy/Sell abs = aggression that stalled.
 */
function barFlowSplitNotional(bar) {
  const buy = Math.max(0, bar.totalBuy ?? 0);
  const sell = Math.max(0, bar.totalSell ?? 0);
  const vol = buy + sell;
  if (vol <= 0) {
    return { askConsumed: 0, bidConsumed: 0, buyAbsorbed: 0, sellAbsorbed: 0 };
  }
  const range = bar.high - bar.low;
  const closePos = range > 0 ? Math.min(1, Math.max(0, (bar.close - bar.low) / range)) : 0.5;
  return {
    askConsumed: buy * closePos,
    bidConsumed: sell * (1 - closePos),
    sellAbsorbed: sell * closePos,
    buyAbsorbed: buy * (1 - closePos),
  };
}

function pctOf(part, total) {
  if (!(total > 0) || !Number.isFinite(part)) return 0;
  return Math.round((part / total) * 100);
}

/**
 * Last N candles: which absorption side and which consumption side is larger, and by how much (%).
 * Uses completed + live bars already on the chart (no lookahead beyond visible history).
 */
function rollingAbsConsSummary(bars, lookback = fpFlowLookback) {
  const slice = (bars ?? []).slice(-lookback);
  let askConsumed = 0;
  let bidConsumed = 0;
  let buyAbsorbed = 0;
  let sellAbsorbed = 0;
  for (const bar of slice) {
    const s = barFlowSplitNotional(bar);
    askConsumed += s.askConsumed;
    bidConsumed += s.bidConsumed;
    buyAbsorbed += s.buyAbsorbed;
    sellAbsorbed += s.sellAbsorbed;
  }

  const absTotal = sellAbsorbed + buyAbsorbed;
  const consTotal = bidConsumed + askConsumed;
  const sellAbsPct = pctOf(sellAbsorbed, absTotal);
  const buyAbsPct = absTotal > 0 ? 100 - sellAbsPct : 0;
  const bidConsPct = pctOf(bidConsumed, consTotal);
  const askConsPct = consTotal > 0 ? 100 - bidConsPct : 0;

  const absLeadPct = Math.abs(sellAbsPct - buyAbsPct);
  const consLeadPct = Math.abs(bidConsPct - askConsPct);
  const absTie = absTotal <= 0 || absLeadPct < 4;
  const consTie = consTotal <= 0 || consLeadPct < 4;

  return {
    candles: slice.length,
    askConsumed,
    bidConsumed,
    buyAbsorbed,
    sellAbsorbed,
    sellAbsPct,
    buyAbsPct,
    bidConsPct,
    askConsPct,
    biggerAbsorption: absTie ? 'TIE' : (sellAbsorbed > buyAbsorbed ? 'SELL' : 'BUY'),
    absorptionLeadPct: absTie ? 0 : absLeadPct,
    biggerConsumption: consTie ? 'TIE' : (bidConsumed > askConsumed ? 'BID' : 'ASK'),
    consumptionLeadPct: consTie ? 0 : consLeadPct,
  };
}

function formatFlow16Line(sum) {
  if (!sum || sum.candles <= 0) return { text: `Last ${fpFlowLookback} · no flow`, tip: '' };
  const text =
    `${sum.candles}c · ` +
    `Seller abs ${sum.sellAbsPct}% · Buyer abs ${sum.buyAbsPct}% · ` +
    `Support con ${sum.bidConsPct}% · Resist con ${sum.askConsPct}%`;
  const tip = [
    `Last ${sum.candles} candles (same split as resist/support con · buyer/seller abs)`,
    '',
    `Seller abs: ${sum.sellAbsPct}% (${fmtVolShort(sum.sellAbsorbed)})`,
    `Buyer abs:  ${sum.buyAbsPct}% (${fmtVolShort(sum.buyAbsorbed)})`,
    `Bigger absorption: ${sum.biggerAbsorption}${sum.biggerAbsorption === 'TIE' ? '' : ` by ${sum.absorptionLeadPct}%`}`,
    '',
    `Support con: ${sum.bidConsPct}% (${fmtVolShort(sum.bidConsumed)})`,
    `Resist con:  ${sum.askConsPct}% (${fmtVolShort(sum.askConsumed)})`,
    `Bigger consumption: ${sum.biggerConsumption}${sum.biggerConsumption === 'TIE' ? '' : ` by ${sum.consumptionLeadPct}%`}`,
  ].join('\n');
  return { text, tip };
}

function barAbsorbed(bar) {
  const vol = (bar.totalBuy ?? 0) + (bar.totalSell ?? 0);
  const delta = (bar.totalBuy ?? 0) - (bar.totalSell ?? 0);
  const range = Math.max(bar.high - bar.low, 1e-9);
  const closePos = (bar.close - bar.low) / range;
  const dominated = vol > 0 && Math.abs(delta / vol) >= 0.25;
  if (dominated && delta < 0 && closePos >= 0.55) return 'SELLERS';
  if (dominated && delta > 0 && closePos <= 0.45) return 'BUYERS';
  return null;
}

function priorSwingLevels(prior) {
  if (!prior.length) return { support: null, resistance: null };
  const recent = prior.slice(-16);
  let resistance = -Infinity;
  let support = Infinity;
  for (const b of recent) {
    if (b.high > resistance) resistance = b.high;
    if (b.low < support) support = b.low;
  }
  if (!Number.isFinite(resistance) || !Number.isFinite(support)) return { support: null, resistance: null };
  return { support, resistance };
}

function barLocationFromPrior(bar, prior) {
  const { support, resistance } = priorSwingLevels(prior);
  if (support == null || resistance == null || resistance <= support) return 'UNKNOWN';
  const band = Math.max((resistance - support) * 0.12, (bar.close || 1) * 0.0015);
  if (bar.close > resistance + band * 0.15) return 'ABOVE_RESISTANCE';
  if (bar.close < support - band * 0.15) return 'BELOW_SUPPORT';
  if (bar.high >= resistance - band) return 'AT_RESISTANCE';
  if (bar.low <= support + band) return 'AT_SUPPORT';
  return 'MID_RANGE';
}

function recentBarAtr(prior, bar) {
  const look = prior.slice(-8);
  if (!look.length) return Math.max(bar.high - bar.low, (bar.close || 1) * 0.002);
  let s = 0;
  for (const b of look) s += Math.max(b.high - b.low, 0);
  return s / look.length || Math.max(bar.high - bar.low, (bar.close || 1) * 0.002);
}

function barVacuumKind(bar, prior) {
  const buy = bar.totalBuy ?? 0;
  const sell = bar.totalSell ?? 0;
  const vol = buy + sell;
  const range = bar.high - bar.low;
  if (range <= 0) return null;
  const atr = recentBarAtr(prior, bar);
  const closePos = (bar.close - bar.low) / range;
  const move = bar.close - bar.open;
  const expanded = range >= atr * 1.15;
  const ran = Math.abs(move) >= atr * 0.45;
  if (!expanded && !ran) return null;
  const deltaPct = vol > 0 ? (buy - sell) / vol : (move > 0 ? 0.3 : move < 0 ? -0.3 : 0);
  if (deltaPct >= 0.18 && move > 0 && closePos >= 0.62) return 'UPSIDE';
  if (deltaPct <= -0.18 && move < 0 && closePos <= 0.38) return 'DOWNSIDE';
  if (move > 0 && closePos >= 0.72 && range >= atr * 1.35) return 'UPSIDE';
  if (move < 0 && closePos <= 0.28 && range >= atr * 1.35) return 'DOWNSIDE';
  return null;
}

function absorptionReversalKind(bar) {
  const abs = barAbsorbed(bar);
  if (abs === 'SELLERS' && bar.close >= bar.open) return 'SELLER';
  if (abs === 'BUYERS' && bar.close <= bar.open) return 'BUYER';
  return null;
}

/**
 * Absorption at a level: aggressive flow is absorbed while price is at the prior swing.
 */
function levelStoryLabel(bars, index) {
  if (index < 1) return null;
  const bar = bars[index];
  const prior = bars.slice(Math.max(0, index - 16), index);
  const absorbed = barAbsorbed(bar);
  const location = barLocationFromPrior(bar, prior);
  if (absorbed === 'BUYERS' && location === 'AT_RESISTANCE') {
    return {
      text: 'ABSORB ASK',
      short: 'ABS ASK',
      color: '#fbbf24',
      tip: 'Absorption at the ask\nAggressive buys hit this high and were absorbed. Price did not leave the level.',
    };
  }
  if (absorbed === 'SELLERS' && location === 'AT_SUPPORT') {
    return {
      text: 'ABSORB BID',
      short: 'ABS BID',
      color: '#60a5fa',
      tip: 'Absorption at the bid\nAggressive sells hit this low and were absorbed. Price did not leave the level.',
    };
  }
  return null;
}

function stopHuntKind(bar, prior) {
  const { support, resistance } = priorSwingLevels(prior);
  if (support == null || resistance == null || resistance <= support) return null;
  const atr = recentBarAtr(prior, bar);
  const range = bar.high - bar.low;
  if (range <= 0) return null;
  const closePos = (bar.close - bar.low) / range;
  const band = Math.max((resistance - support) * 0.08, atr * 0.35);
  if (bar.high >= resistance + band * 0.2 && bar.close < resistance && closePos <= 0.42) return 'HIGH';
  if (bar.low <= support - band * 0.2 && bar.close > support && closePos >= 0.58) return 'LOW';
  return null;
}

/** Vacuum stretch score 0–100 — only extreme stretches clear the dominance gate. */
function vacuumStretchScore(bar, prior) {
  const atr = recentBarAtr(prior, bar);
  const range = bar.high - bar.low;
  const stretch = atr > 0 ? range / atr : 1;
  return Math.max(0, Math.min(100, 40 + (stretch - 1) * 35));
}

const LIQ_DOMINANCE_SCORE = 70;
const LIQ_DOMINANCE_MARGIN = 15;

/**
 * Layered candle story (CONTROL / LIQUIDITY / SPECIAL / OUTCOME).
 * Compact headline priority: special → control → extreme dominant liquidity.
 * No next-bar lookahead.
 */
function strategyStoryForBar(allBars, idx) {
  const bar = allBars[idx];
  const prior = allBars.slice(Math.max(0, idx - 20), idx);
  const win = fpBarWinner(bar);
  const absorbed = barAbsorbed(bar);
  const location = barLocationFromPrior(bar, prior);
  const move = bar.close - bar.open;
  const range = Math.max(bar.high - bar.low, 1e-9);
  const bodyFrac = Math.abs(move) / range;
  const vac = barVacuumKind(bar, prior);
  const stretch = vacuumStretchScore(bar, prior);

  // CONTROL
  let control = 'UNCLEAR';
  if (win.id === 'AGGRESSIVE_BUYERS') control = 'BUYER_IN_CONTROL';
  else if (win.id === 'AGGRESSIVE_SELLERS') control = 'SELLER_IN_CONTROL';
  else if (win.id === 'PASSIVE_BUYERS' || win.id === 'PASSIVE_SELLERS' || win.id === 'BALANCED') control = 'BALANCED';

  // SPECIAL EVENT
  let special = null;
  const hunt = stopHuntKind(bar, prior);
  if (hunt === 'HIGH') special = 'STOP_HUNT_HIGH';
  else if (hunt === 'LOW') special = 'STOP_HUNT_LOW';
  else if (location === 'AT_SUPPORT' && (absorbed === 'SELLERS' || win.id === 'PASSIVE_BUYERS' || win.id === 'AGGRESSIVE_BUYERS')) {
    special = 'HELD_SUPPORT';
  } else if (location === 'AT_RESISTANCE' && (absorbed === 'BUYERS' || win.id === 'PASSIVE_SELLERS' || win.id === 'AGGRESSIVE_SELLERS')) {
    special = 'REJECTED_RESISTANCE';
  } else if (absorbed === 'SELLERS' || win.id === 'PASSIVE_BUYERS') special = 'SELLER_ABSORBED';
  else if (absorbed === 'BUYERS' || win.id === 'PASSIVE_SELLERS') special = 'BUYER_ABSORBED';

  // LIQUIDITY — heuristic pull only; never forced as headline without dominance.
  let askPull = vac === 'UPSIDE' ? stretch : 0;
  let bidPull = vac === 'DOWNSIDE' ? stretch : 0;
  // Consumption proxy from battle shares (display only; not book accounting).
  const battle = barBattlePercents(bar);
  let askConsume = 0;
  let bidConsume = 0;
  if (battle) {
    const asks = battle.find((r) => r.key === 'ASKS_CONSUMED');
    const bids = battle.find((r) => r.key === 'BIDS_CONSUMED');
    askConsume = asks?.pct ?? 0;
    bidConsume = bids?.pct ?? 0;
  }
  const liqCandidates = [
    { event: 'ASKS_PULLED', score: askPull },
    { event: 'BIDS_PULLED', score: bidPull },
    { event: 'ASKS_CONSUMED', score: askConsume },
    { event: 'BIDS_CONSUMED', score: bidConsume },
  ].sort((a, b) => b.score - a.score);
  const topLiq = liqCandidates[0];
  const secondLiq = liqCandidates[1];
  const liqDominant =
    topLiq &&
    topLiq.score >= LIQ_DOMINANCE_SCORE &&
    topLiq.score - (secondLiq?.score ?? 0) >= LIQ_DOMINANCE_MARGIN
      ? topLiq.event
      : 'NONE';

  // OUTCOME (same candle only)
  let outcome = 'NEUTRAL';
  let outcomeDir = move > 0 ? 'UP' : move < 0 ? 'DOWN' : 'NONE';
  if (special === 'STOP_HUNT_LOW' || special === 'STOP_HUNT_HIGH') {
    outcome = 'REVERSAL';
    outcomeDir = special === 'STOP_HUNT_LOW' ? 'UP' : 'DOWN';
  } else if (special === 'BUYER_ABSORBED' || special === 'SELLER_ABSORBED') {
    outcome = bodyFrac < 0.3 ? 'NO_FOLLOW_THROUGH' : 'PRICE_FAILED';
  } else if (
    (control === 'BUYER_IN_CONTROL' && move > 0) ||
    (control === 'SELLER_IN_CONTROL' && move < 0)
  ) {
    outcome = bodyFrac >= 0.3 ? 'PRICE_FOLLOWED' : 'CONTINUATION';
  }

  const detail = {
    control,
    liquidity: liqDominant,
    special,
    outcome,
    outcomeDir,
    location,
    askPull,
    bidPull,
    askConsume,
    bidConsume,
  };

  // Headline priority: special → control → extreme liquidity
  if (special === 'STOP_HUNT_HIGH') {
    return { badge: 'SHORT', line1: 'Stop hunt high', line2: outcomeLine(outcome, outcomeDir), color: '#e879f9', detail };
  }
  if (special === 'STOP_HUNT_LOW') {
    return { badge: 'LONG', line1: 'Stop hunt low', line2: outcomeLine(outcome, outcomeDir), color: '#e879f9', detail };
  }
  if (special === 'HELD_SUPPORT') {
    return { badge: 'LONG', line1: 'Held support', line2: 'buyers defended', color: '#22c55e', detail };
  }
  if (special === 'REJECTED_RESISTANCE') {
    return { badge: 'SHORT', line1: 'Rejected resist', line2: 'sellers capped', color: '#ef4444', detail };
  }
  if (special === 'SELLER_ABSORBED') {
    return { badge: biasFromControl(control, 'WAIT'), line1: 'Sellers absorbed', line2: 'bids held', color: '#7dd3fc', detail };
  }
  if (special === 'BUYER_ABSORBED') {
    return { badge: biasFromControl(control, 'WAIT'), line1: 'Buyers absorbed', line2: 'asks held', color: '#fbbf24', detail };
  }

  if (control === 'BUYER_IN_CONTROL') {
    const sub = liqDominant !== 'NONE' && topLiq.score >= 85
      ? liqHeadline(liqDominant)
      : outcomeLine(outcome, outcomeDir);
    return { badge: 'LONG', line1: 'Buyer in control', line2: sub, color: '#22c55e', detail };
  }
  if (control === 'SELLER_IN_CONTROL') {
    const sub = liqDominant !== 'NONE' && topLiq.score >= 85
      ? liqHeadline(liqDominant)
      : outcomeLine(outcome, outcomeDir);
    return { badge: 'SHORT', line1: 'Seller in control', line2: sub, color: '#ef4444', detail };
  }

  if (liqDominant !== 'NONE' && topLiq.score >= 85) {
    const badge = liqDominant.includes('ASK') ? 'LONG' : 'SHORT';
    return {
      badge,
      line1: liqHeadline(liqDominant),
      line2: outcomeLine(outcome, outcomeDir),
      color: badge === 'LONG' ? '#22d3ee' : '#fb923c',
      detail,
    };
  }

  return { badge: 'WAIT', line1: 'No clear edge', line2: '', color: '#8b949e', detail };
}

function biasFromControl(control, fallback) {
  if (control === 'BUYER_IN_CONTROL') return 'LONG';
  if (control === 'SELLER_IN_CONTROL') return 'SHORT';
  return fallback;
}

function outcomeLine(outcome, dir) {
  if (outcome === 'PRICE_FOLLOWED') return dir === 'UP' ? 'price followed up' : dir === 'DOWN' ? 'price followed down' : 'price followed';
  if (outcome === 'REVERSAL') return dir === 'UP' ? 'reversed up' : dir === 'DOWN' ? 'reversed down' : 'reversal';
  if (outcome === 'CONTINUATION') return 'continuation';
  if (outcome === 'NO_FOLLOW_THROUGH') return 'no follow-through';
  if (outcome === 'PRICE_FAILED') return 'price failed';
  if (outcome === 'PENDING') return 'pending';
  return '';
}

function liqHeadline(event) {
  switch (event) {
    case 'ASKS_PULLED': return 'Asks pulled';
    case 'BIDS_PULLED': return 'Bids pulled';
    case 'ASKS_CONSUMED': return 'Asks consumed';
    case 'BIDS_CONSUMED': return 'Bids consumed';
    case 'ASKS_REPLENISHED': return 'Asks replenished';
    case 'BIDS_REPLENISHED': return 'Bids replenished';
    case 'ASKS_SURVIVING': return 'Asks surviving';
    case 'BIDS_SURVIVING': return 'Bids surviving';
    default: return '';
  }
}

/** Detailed multi-layer tooltip text for a story. */
function strategyStoryTooltip(story) {
  if (!story?.detail) return '';
  const d = story.detail;
  const lines = [
    `CONTROL  ${fmtToken(d.control)}`,
    `LIQUIDITY  ${fmtToken(d.liquidity)}`,
    `  ask consumed ${Math.round(d.askConsume)}  pulled ${Math.round(d.askPull)}`,
    `  bid consumed ${Math.round(d.bidConsume)}  pulled ${Math.round(d.bidPull)}`,
    `SPECIAL  ${fmtToken(d.special || 'NONE')}`,
    `OUTCOME  ${fmtToken(d.outcome)}${d.outcomeDir && d.outcomeDir !== 'NONE' ? ' ' + d.outcomeDir : ''}`,
  ];
  return lines.join('\n');
}

function fmtToken(v) {
  return String(v || 'NONE').replace(/_/g, ' ').toLowerCase();
}

/* ── Primary sequence short + secondary micro-state (client) ─────────────── */

const PRIMARY_LABEL_SHORT_MAP = {
  STOP_HUNT_HIGH: 'SWEEP H',
  STOP_HUNT_LOW: 'SWEEP L',
  BUYER_ABSORBED: 'BUY ABS',
  SELLER_ABSORBED: 'SELL ABS',
  REJECTED_RESISTANCE: 'BUY FAIL',
  HELD_SUPPORT: 'SELL FAIL',
  BUYER_IN_CONTROL: 'BUY CTRL',
  SELLER_IN_CONTROL: 'SELL CTRL',
  BREAKOUT_ACCEPTANCE: 'BREAKOUT',
  BREAKDOWN_ACCEPTANCE: 'BREAKDOWN',
};

const MICRO_LABEL_SHORT = {
  MOVE_UP: 'MOVE ↑',
  MOVE_DOWN: 'MOVE ↓',
  CONT_UP: 'CONT ↑',
  CONT_DOWN: 'CONT ↓',
  BUYER_NO_PROGRESS: 'BUYER NP',
  SELLER_NO_PROGRESS: 'SELLER NP',
  REJECT_UP: 'REJECT ↑',
  REJECT_DOWN: 'REJECT ↓',
  ACCEPT_UP: 'ACCEPT ↑',
  ACCEPT_DOWN: 'ACCEPT ↓',
};

const MICRO_LABEL_PRIORITY = {
  ACCEPT_UP: 100,
  ACCEPT_DOWN: 100,
  REJECT_UP: 90,
  REJECT_DOWN: 90,
  BUYER_NO_PROGRESS: 80,
  SELLER_NO_PROGRESS: 80,
  CONT_UP: 70,
  CONT_DOWN: 70,
  MOVE_UP: 60,
  MOVE_DOWN: 60,
};

const MICRO_CFG = {
  moveMinBps: 15,
  moveMinBodyEfficiency: 0.28,
  npEffortHigh: 62,
  npMaxDispBps: 8,
  npResultWeak: 28,
  rejectMinExcursionBps: 8,
  rejectCloseBeyondFrac: 0.35,
  acceptMinBeyondBps: 6,
  maxSecondaryLabels: 2,
  contMinBps: 12,
};

function primaryShortFromStory(story) {
  const d = story?.detail;
  if (!d) return '';
  if (d.special && PRIMARY_LABEL_SHORT_MAP[d.special]) return PRIMARY_LABEL_SHORT_MAP[d.special];
  if (d.control && PRIMARY_LABEL_SHORT_MAP[d.control]) return PRIMARY_LABEL_SHORT_MAP[d.control];
  if (d.liquidity === 'ASKS_CONSUMED' && d.outcome === 'PRICE_FOLLOWED') return 'BUY EFF';
  if (d.liquidity === 'BIDS_CONSUMED' && d.outcome === 'PRICE_FOLLOWED') return 'SELL EFF';
  return '';
}

function primaryBiasFromStory(story) {
  const d = story?.detail;
  if (!d) return 'NEUTRAL';
  if (d.special === 'STOP_HUNT_LOW' || d.control === 'BUYER_IN_CONTROL' || d.special === 'HELD_SUPPORT') return 'BULLISH';
  if (d.special === 'STOP_HUNT_HIGH' || d.control === 'SELLER_IN_CONTROL' || d.special === 'REJECTED_RESISTANCE') return 'BEARISH';
  if (d.outcomeDir === 'UP') return 'BULLISH';
  if (d.outcomeDir === 'DOWN') return 'BEARISH';
  return 'NEUTRAL';
}

function microEffortScores(buy, sell, delta) {
  const vol = buy + sell;
  if (vol <= 0) return { buyEffort: 0, sellEffort: 0 };
  const dAmp = Math.min(1, Math.abs(delta) / vol) * 40;
  return {
    buyEffort: Math.round(Math.min(100, (buy / vol) * 70 + (delta > 0 ? dAmp : 0))),
    sellEffort: Math.round(Math.min(100, (sell / vol) * 70 + (delta < 0 ? dAmp : 0))),
  };
}

function microResultScore(dispBps, dir) {
  const raw = dir === 'UP' ? dispBps : -dispBps;
  if (raw <= 0) return Math.max(0, 20 + raw);
  return Math.min(100, Math.round((raw / 16) * 100));
}

function microRefsForBar(bar, prior) {
  const { support, resistance } = priorSwingLevels(prior);
  const refs = [];
  if (resistance != null && Number.isFinite(resistance)) {
    refs.push({ kind: 'SWING_HIGH', price: resistance });
    refs.push({ kind: 'RESISTANCE', price: resistance, zoneLow: resistance * 0.999, zoneHigh: resistance * 1.001 });
  }
  if (support != null && Number.isFinite(support)) {
    refs.push({ kind: 'SWING_LOW', price: support });
    refs.push({ kind: 'SUPPORT', price: support, zoneLow: support * 0.999, zoneHigh: support * 1.001 });
  }
  return refs;
}

function collectMicroCandidates(bar, metrics, priorDir, story) {
  const cfg = MICRO_CFG;
  const disp = metrics?.displacementBps ?? 0;
  const body = metrics?.bodyEfficiency ?? 0;
  const buy = bar.totalBuy ?? 0;
  const sell = bar.totalSell ?? 0;
  const delta = metrics?.delta ?? buy - sell;
  const efforts = microEffortScores(buy, sell, delta);
  const upResult = microResultScore(disp, 'UP');
  const downResult = microResultScore(disp, 'DOWN');
  const references = bar._microRefs ?? [];
  const open = bar.open;
  const cands = [];

  for (const ref of references) {
    const hi = ref.zoneHigh ?? ref.price;
    const lo = ref.zoneLow ?? ref.price;
    if ((ref.kind === 'SWING_HIGH' || ref.kind === 'RESISTANCE') && bar.close > hi) {
      const beyond = open > 0 ? ((bar.close - hi) / open) * 10000 : 0;
      const bodyAbove = Math.min(bar.open, bar.close) > hi;
      if (beyond >= cfg.acceptMinBeyondBps && (bodyAbove || disp >= cfg.moveMinBps * 0.6)) {
        cands.push({
          label: 'ACCEPT_UP',
          score: Math.min(100, beyond + 25),
          tip: `ACCEPT ↑\nReference: ${ref.kind} ${hi}\nClose: above zone\nFollow-through: ${disp > 0 ? 'yes' : 'no'}`,
        });
      }
    }
    if ((ref.kind === 'SWING_LOW' || ref.kind === 'SUPPORT') && bar.close < lo) {
      const beyond = open > 0 ? ((lo - bar.close) / open) * 10000 : 0;
      const bodyBelow = Math.max(bar.open, bar.close) < lo;
      if (beyond >= cfg.acceptMinBeyondBps && (bodyBelow || disp <= -cfg.moveMinBps * 0.6)) {
        cands.push({
          label: 'ACCEPT_DOWN',
          score: Math.min(100, beyond + 25),
          tip: `ACCEPT ↓\nReference: ${ref.kind} ${lo}\nClose: below zone\nFollow-through: ${disp < 0 ? 'yes' : 'no'}`,
        });
      }
    }
  }

  for (const ref of references) {
    const hi = ref.zoneHigh ?? ref.price;
    const lo = ref.zoneLow ?? ref.price;
    const range = Math.max(bar.high - bar.low, 1e-12);
    if (ref.kind === 'SWING_HIGH' || ref.kind === 'RESISTANCE') {
      const excursion = open > 0 ? ((bar.high - hi) / open) * 10000 : 0;
      const upperWickFrac = (bar.high - Math.max(bar.open, bar.close)) / range;
      if (excursion >= cfg.rejectMinExcursionBps && bar.close <= hi && upperWickFrac >= cfg.rejectCloseBeyondFrac) {
        cands.push({
          label: 'REJECT_UP',
          score: Math.min(100, excursion + 20),
          tip: `REJECT ↑\nReference: ${ref.kind} ${hi}\nExcursion: +${excursion.toFixed(0)}bp\nClose: back below level\nAcceptance: No`,
        });
      }
    }
    if (ref.kind === 'SWING_LOW' || ref.kind === 'SUPPORT') {
      const excursion = open > 0 ? ((lo - bar.low) / open) * 10000 : 0;
      const lowerWickFrac = (Math.min(bar.open, bar.close) - bar.low) / range;
      if (excursion >= cfg.rejectMinExcursionBps && bar.close >= lo && lowerWickFrac >= cfg.rejectCloseBeyondFrac) {
        cands.push({
          label: 'REJECT_DOWN',
          score: Math.min(100, excursion + 20),
          tip: `REJECT ↓\nReference: ${ref.kind} ${lo}\nExcursion: +${excursion.toFixed(0)}bp\nClose: back above level\nAcceptance: No`,
        });
      }
    }
  }
  if (story?.detail?.special === 'REJECTED_RESISTANCE') {
    cands.push({ label: 'REJECT_UP', score: 88, tip: 'REJECT ↑\nFrom rejected resistance special' });
  }

  if (
    efforts.buyEffort >= cfg.npEffortHigh &&
    delta > 0 &&
    upResult <= cfg.npResultWeak &&
    disp <= cfg.npMaxDispBps
  ) {
    cands.push({
      label: 'BUYER_NO_PROGRESS',
      score: efforts.buyEffort,
      tip: `BUYER NP\nBuy Effort: ${efforts.buyEffort}\nDelta: ${delta >= 0 ? '+' : ''}${fmtVolShort(Math.abs(delta))}\nDisplacement: ${disp >= 0 ? '+' : ''}${disp.toFixed(0)}bp\nUp Result: ${upResult}\n\nInterpretation:\nBuyers attacked aggressively but made little upward progress.`,
    });
  } else if (
    efforts.sellEffort >= cfg.npEffortHigh &&
    delta < 0 &&
    downResult <= cfg.npResultWeak &&
    disp >= -cfg.npMaxDispBps
  ) {
    cands.push({
      label: 'SELLER_NO_PROGRESS',
      score: efforts.sellEffort,
      tip: `SELLER NP\nSell Effort: ${efforts.sellEffort}\nDelta: ${delta >= 0 ? '+' : ''}${fmtVolShort(Math.abs(delta))}\nDisplacement: ${disp >= 0 ? '+' : ''}${disp.toFixed(0)}bp\nDown Result: ${downResult}\n\nInterpretation:\nSellers attacked aggressively but made little downward progress.`,
    });
  }

  if (priorDir === 'UP' && disp >= cfg.contMinBps && bar.close >= bar.open) {
    cands.push({ label: 'CONT_UP', score: Math.min(100, Math.abs(disp) + 10), tip: 'CONT ↑\nContinues prior bullish context' });
  } else if (priorDir === 'DOWN' && disp <= -cfg.contMinBps && bar.close <= bar.open) {
    cands.push({ label: 'CONT_DOWN', score: Math.min(100, Math.abs(disp) + 10), tip: 'CONT ↓\nContinues prior bearish context' });
  }

  if (Math.abs(disp) >= cfg.moveMinBps && body >= cfg.moveMinBodyEfficiency) {
    if (disp > 0) cands.push({ label: 'MOVE_UP', score: Math.min(100, Math.abs(disp)), tip: `MOVE ↑\nDisplacement: +${disp.toFixed(1)}bp` });
    else cands.push({ label: 'MOVE_DOWN', score: Math.min(100, Math.abs(disp)), tip: `MOVE ↓\nDisplacement: ${disp.toFixed(1)}bp` });
  }

  return cands;
}

function selectMicroSecondaries(cands) {
  const cfg = MICRO_CFG;
  const byLabel = new Map();
  for (const c of cands) {
    const prev = byLabel.get(c.label);
    if (!prev || c.score > prev.score) byLabel.set(c.label, c);
  }
  let list = [...byLabel.values()];
  if (list.some((c) => c.label === 'ACCEPT_UP')) list = list.filter((c) => c.label !== 'REJECT_UP');
  if (list.some((c) => c.label === 'ACCEPT_DOWN')) list = list.filter((c) => c.label !== 'REJECT_DOWN');
  if (list.some((c) => c.label === 'CONT_UP')) list = list.filter((c) => c.label !== 'MOVE_UP');
  if (list.some((c) => c.label === 'CONT_DOWN')) list = list.filter((c) => c.label !== 'MOVE_DOWN');
  if (list.some((c) => c.label === 'BUYER_NO_PROGRESS')) list = list.filter((c) => c.label !== 'MOVE_UP');
  if (list.some((c) => c.label === 'SELLER_NO_PROGRESS')) list = list.filter((c) => c.label !== 'MOVE_DOWN');

  const catOf = (l) => {
    if (l.startsWith('MOVE')) return 'MOVE';
    if (l.startsWith('CONT')) return 'CONT';
    if (l.includes('NO_PROGRESS')) return 'NP';
    if (l.startsWith('REJECT')) return 'REJECT';
    if (l.startsWith('ACCEPT')) return 'ACCEPT';
    return l;
  };
  const best = new Map();
  for (const c of list) {
    const cat = catOf(c.label);
    const rank = (MICRO_LABEL_PRIORITY[c.label] || 0) * 1000 + c.score;
    const prev = best.get(cat);
    const prevRank = prev ? (MICRO_LABEL_PRIORITY[prev.label] || 0) * 1000 + prev.score : -1;
    if (!prev || rank > prevRank) best.set(cat, c);
  }
  return [...best.values()]
    .sort((a, b) => (MICRO_LABEL_PRIORITY[b.label] - MICRO_LABEL_PRIORITY[a.label]) || (b.score - a.score))
    .slice(0, cfg.maxSecondaryLabels);
}

const LOCATION_LABEL_SHORT = {
  NONE: '',
  ABOVE_SUPPORT: 'ABOVE SUP',
  NEAR_SUPPORT: 'NEAR SUP',
  AT_SUPPORT: 'AT SUP',
  INSIDE_SUPPORT: 'IN SUP',
  BELOW_SUPPORT: 'BELOW SUP',
  BELOW_RESISTANCE: 'BELOW RES',
  NEAR_RESISTANCE: 'NEAR RES',
  AT_RESISTANCE: 'AT RES',
  INSIDE_RESISTANCE: 'IN RES',
  ABOVE_RESISTANCE: 'ABOVE RES',
  BETWEEN_LEVELS: 'BETWEEN',
  AT_SWING_HIGH: 'AT SH',
  NEAR_SWING_HIGH: 'NEAR SH',
  ABOVE_SWING_HIGH: 'ABOVE SH',
  AT_SWING_LOW: 'AT SL',
  NEAR_SWING_LOW: 'NEAR SL',
  BELOW_SWING_LOW: 'BELOW SL',
};


const LOCATION_PRIORITY = {
  INSIDE_SUPPORT: 100,
  INSIDE_RESISTANCE: 100,
  AT_SUPPORT: 90,
  AT_RESISTANCE: 90,
  NEAR_SUPPORT: 80,
  NEAR_RESISTANCE: 80,
  ABOVE_RESISTANCE: 70,
  BELOW_SUPPORT: 70,
  ABOVE_SUPPORT: 60,
  BELOW_RESISTANCE: 60,
  AT_SWING_HIGH: 50,
  AT_SWING_LOW: 50,
  NEAR_SWING_HIGH: 40,
  NEAR_SWING_LOW: 40,
  ABOVE_SWING_HIGH: 30,
  BELOW_SWING_LOW: 30,
  BETWEEN_LEVELS: 20,
  NONE: 0,
};

function locationBps(price, dist) {
  if (!(price > 0) || !Number.isFinite(dist)) return 0;
  return (Math.abs(dist) / price) * 10_000;
}

function classifyChartLocation(bar, prior, secondaryLabels = []) {
  const { support, resistance } = priorSwingLevels(prior);
  const atr = recentBarAtr(prior, bar);
  const proxBps = atr > 0 && bar.close > 0 ? (atr * 0.35) / bar.close * 10_000 : 12;
  const atBps = 4;
  const zonePad = Math.max(atr * 0.08, (bar.close || 1) * 0.0004);
  const supportZ = support != null
    ? { lo: support - zonePad, hi: support + zonePad }
    : null;
  const resistZ = resistance != null
    ? { lo: resistance - zonePad, hi: resistance + zonePad }
    : null;

  const acceptedUp = secondaryLabels.includes('ACCEPT_UP');
  const acceptedDn = secondaryLabels.includes('ACCEPT_DOWN');
  const rejectedUp = secondaryLabels.includes('REJECT_UP');
  const rejectedDn = secondaryLabels.includes('REJECT_DOWN');
  const c = bar.close;
  const cands = [];

  if (supportZ) {
    if (rejectedDn) cands.push('AT_SUPPORT');
    else if (c >= supportZ.lo && c <= supportZ.hi) cands.push('INSIDE_SUPPORT');
    else if (c < supportZ.lo) {
      const d = locationBps(c, supportZ.lo - c);
      if (acceptedDn) cands.push('BELOW_SUPPORT');
      else if (d <= atBps) cands.push('AT_SUPPORT');
      else if (d <= proxBps) cands.push('NEAR_SUPPORT');
      else cands.push('BELOW_SUPPORT');
    } else {
      const d = locationBps(c, c - supportZ.hi);
      if (d <= atBps) cands.push('AT_SUPPORT');
      else if (d <= proxBps) cands.push('NEAR_SUPPORT');
      else cands.push('ABOVE_SUPPORT');
    }
  }

  if (resistZ) {
    if (rejectedUp) cands.push('AT_RESISTANCE');
    else if (c >= resistZ.lo && c <= resistZ.hi) cands.push('INSIDE_RESISTANCE');
    else if (c > resistZ.hi) {
      const d = locationBps(c, c - resistZ.hi);
      if (acceptedUp) cands.push('ABOVE_RESISTANCE');
      else if (d <= atBps) cands.push('AT_RESISTANCE');
      else if (d <= proxBps) cands.push('NEAR_RESISTANCE');
      else cands.push('AT_RESISTANCE');
    } else {
      const d = locationBps(c, resistZ.lo - c);
      if (d <= atBps) cands.push('AT_RESISTANCE');
      else if (d <= proxBps) cands.push('NEAR_RESISTANCE');
      else cands.push('BELOW_RESISTANCE');
    }
  }

  if (resistance != null) {
    const d = locationBps(c, c - resistance);
    if (d <= atBps) cands.push('AT_SWING_HIGH');
    else if (c > resistance && d <= proxBps) cands.push('NEAR_SWING_HIGH');
    else if (c > resistance) cands.push('ABOVE_SWING_HIGH');
    else if (d <= proxBps) cands.push('NEAR_SWING_HIGH');
  }
  if (support != null) {
    const d = locationBps(c, support - c);
    if (d <= atBps) cands.push('AT_SWING_LOW');
    else if (c < support && d <= proxBps) cands.push('NEAR_SWING_LOW');
    else if (c < support) cands.push('BELOW_SWING_LOW');
    else if (d <= proxBps) cands.push('NEAR_SWING_LOW');
  }

  if (supportZ && resistZ) {
    const distSup = locationBps(c, c - supportZ.hi);
    const distRes = locationBps(c, resistZ.lo - c);
    if (c > supportZ.hi && c < resistZ.lo && distSup > proxBps && distRes > proxBps) {
      cands.push('BETWEEN_LEVELS');
    }
  }

  const uniq = [...new Set(cands)];
  const hasBetween = uniq.includes('BETWEEN_LEVELS');
  const tightSr = uniq.some((x) => /^(INSIDE_|AT_|NEAR_)/.test(x) && (x.includes('SUPPORT') || x.includes('RESISTANCE')));
  let list = uniq;
  if (hasBetween && !tightSr) {
    list = list.filter((x) => x !== 'ABOVE_SUPPORT' && x !== 'BELOW_RESISTANCE');
  }
  list.sort((a, b) => (LOCATION_PRIORITY[b] || 0) - (LOCATION_PRIORITY[a] || 0));
  const primary = list[0] || 'NONE';
  const confluence = list.slice(1);

  const tip = [
    `LOCATION  ${LOCATION_LABEL_SHORT[primary] || primary}`,
    '',
    resistZ ? `Nearest Resistance: ${resistZ.lo.toFixed(4)}–${resistZ.hi.toFixed(4)}` : null,
    supportZ ? `Nearest Support: ${supportZ.lo.toFixed(4)}–${supportZ.hi.toFixed(4)}` : null,
    `Proximity band: ${proxBps.toFixed(1)} bp`,
    confluence.length ? `Confluence: ${confluence.map((x) => LOCATION_LABEL_SHORT[x] || x).join(', ')}` : null,
  ].filter(Boolean).join('\n');

  return { label: primary, short: LOCATION_LABEL_SHORT[primary] || '', confluence, tip, supportZ, resistZ };
}

function annotateBarsPrimaryMicro(bars, flowByTime, { lastIsLive = false } = {}) {
  const out = new Map();
  let priorDir = 'NONE';
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const prior = bars.slice(Math.max(0, i - 20), i);
    bar._microRefs = microRefsForBar(bar, prior);
    const story = strategyStoryForBar(bars, i);
    const metrics = flowByTime.get(bar.time);
    const primaryShort = primaryShortFromStory(story);
    const bias = primaryBiasFromStory(story);
    const provisional = lastIsLive && i === bars.length - 1;
    const cands = collectMicroCandidates(bar, metrics, priorDir, story);
    const secondary = selectMicroSecondaries(cands);
    const secLabels = secondary.map((s) => s.label);
    const location = classifyChartLocation(bar, prior, secLabels);
    const locShort = provisional && location.short
      ? `${location.short}?`
      : location.short;
    const secMapped = secondary.map((s) => ({
      short: provisional
        ? MICRO_LABEL_SHORT[s.label].replace('↑', '↑?').replace('↓', '↓?').replace(' NP', ' NP?')
        : MICRO_LABEL_SHORT[s.label],
      label: s.label,
      tip: '',
    }));
    out.set(bar.time, {
      primaryShort: provisional && primaryShort ? `${primaryShort}?` : primaryShort,
      primaryColor: bias === 'BULLISH' ? '#22c55e' : bias === 'BEARISH' ? '#ef4444' : '#8b949e',
      secondary: secMapped,
      locationShort: locShort,
      locationLabel: location.label,
      tip: [provisional && primaryShort ? `${primaryShort}?` : primaryShort, ...secMapped.map((s) => s.short), locShort]
        .filter(Boolean)
        .join(' · '),
      bias,
      provisional,
    });
    if (secondary.some((s) => s.label === 'CONT_UP' || s.label === 'MOVE_UP' || s.label === 'ACCEPT_UP') || bias === 'BULLISH') {
      priorDir = 'UP';
    } else if (secondary.some((s) => s.label === 'CONT_DOWN' || s.label === 'MOVE_DOWN' || s.label === 'ACCEPT_DOWN') || bias === 'BEARISH') {
      priorDir = 'DOWN';
    }
  }
  return out;
}

const BATTLE_CHIP_Y = 82;
const BATTLE_ROW_H = 15;
/** STRONG SUPPORT / STRONG RESIST, one line under the battle chip. */
const BOOK_LABEL_Y = 104;
const DELTA_LABEL_FIRST_OFFSET = 124;

/**
 * Resting liquidity that had to come back during the candle.
 * Asks replenished = aggressive buys that did not lift the close.
 * Bids replenished = aggressive sells that did not push the close down.
 */
function barReplenishment(bar) {
  const buy = Math.max(0, bar.totalBuy ?? 0);
  const sell = Math.max(0, bar.totalSell ?? 0);
  if (buy + sell <= 0) return null;
  const range = bar.high - bar.low;
  const closePos = range > 0 ? Math.min(1, Math.max(0, (bar.close - bar.low) / range)) : 0.5;
  const ask = buy * (1 - closePos);
  const bid = sell * closePos;
  return {
    buy,
    sell,
    ask,
    bid,
    askPct: buy > 0 ? Math.round((ask / buy) * 100) : 0,
    bidPct: sell > 0 ? Math.round((bid / sell) * 100) : 0,
  };
}

function drawBarReplenishment(ctx, repl, cx, y0, maxW) {
  if (!repl) return null;
  const narrow = maxW < 108;
  const rows = [
    {
      text: narrow ? `A ${repl.askPct}% ${fmtVolShort(repl.ask)}` : `asks ${repl.askPct}% ${fmtVolShort(repl.ask)}`,
      color: '#fbbf24',
    },
    {
      text: narrow ? `B ${repl.bidPct}% ${fmtVolShort(repl.bid)}` : `bids ${repl.bidPct}% ${fmtVolShort(repl.bid)}`,
      color: '#60a5fa',
    },
  ];
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '600 10px JetBrains Mono, monospace';
  rows.forEach((row, i) => {
    const y = y0 + i * BATTLE_ROW_H;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.strokeText(row.text, cx, y, maxW - 2);
    ctx.fillStyle = row.color;
    ctx.fillText(row.text, cx, y, maxW - 2);
  });
  ctx.restore();
  return {
    x0: cx - maxW / 2,
    x1: cx + maxW / 2,
    y0: y0 - 8,
    y1: y0 + BATTLE_ROW_H * 2 - 4,
    tip: [
      'Aggressive volume against replenishment',
      `Buys ${fmtVolShort(repl.buy)} · asks replenished ${fmtVolShort(repl.ask)} · ${repl.askPct}% of the buy volume`,
      `Sells ${fmtVolShort(repl.sell)} · bids replenished ${fmtVolShort(repl.bid)} · ${repl.bidPct}% of the sell volume`,
    ].join('\n'),
  };
}

function formatImbalancePct(imbalance) {
  const pct = Math.round(imbalance * 100);
  if (pct === 0) return '0%';
  const sign = pct > 0 ? '+' : '−';
  return `${sign}${Math.abs(pct)}%`;
}

function battleRowLabel(row, narrow) {
  const name = narrow
    ? ({ 'resist con': 'res', 'buyer abs': 'buy', 'seller abs': 'sell', 'support con': 'sup' }[row.text] ?? row.text)
    : row.text;
  return `${name} ${row.pct}%`;
}

function drawBarBattlePercents(ctx, rows, cx, y0, maxW) {
  if (!rows?.length) return;
  const narrow = maxW < 78;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - maxW / 2, y0 - 9, maxW, BATTLE_ROW_H * rows.length + 4);
  ctx.clip();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  rows.forEach((row, i) => {
    const y = y0 + i * BATTLE_ROW_H;
    ctx.font = row.strong ? '700 10px Inter, system-ui, sans-serif' : '500 10px Inter, system-ui, sans-serif';
    ctx.globalAlpha = row.strong ? 1 : 0.45;
    ctx.fillStyle = row.color;
    ctx.fillText(battleRowLabel(row, narrow), cx, y, maxW - 2);
  });
  ctx.restore();
}

function drawBarBattleVerdict(ctx, verdict, cx, y, maxW) {
  if (!verdict) return null;
  const dense = maxW < 78;
  const { text, color } = battleVerdictLabel(verdict, dense);
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - maxW / 2, y - 12, maxW, 24);
  ctx.clip();
  ctx.font = dense ? '700 10px JetBrains Mono, monospace' : '700 11px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const h = 18;
  const w = Math.max(8, Math.min(maxW - 2, ctx.measureText(text).width + 14));
  const x = cx - w / 2;
  const top = y - h / 2;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, top, w, h, 9);
  else ctx.rect(x, top, w, h);
  ctx.fillStyle = '#0d1117';
  ctx.fill();
  ctx.fillStyle = `${color}33`;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillText(text, cx, y + 0.5, w - 8);
  ctx.restore();
  return { x0: x, x1: x + w, y0: top, y1: top + h, tip: battleVerdictTip(verdict) };
}

function drawCouldntLabel(ctx, label, cx, y, maxW) {
  if (!label) return null;
  const dense = maxW < 108;
  const text = dense ? label.short : label.text;
  ctx.save();
  ctx.font = '800 11px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const h = 16;
  const w = Math.max(8, Math.min(maxW, ctx.measureText(text).width + 14));
  const x = cx - w / 2;
  const top = y - h / 2;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(x, top, w, h, 8);
  else ctx.rect(x, top, w, h);
  ctx.fillStyle = '#0d1117';
  ctx.fill();
  ctx.fillStyle = `${label.color}33`;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = label.color;
  ctx.stroke();
  ctx.fillStyle = label.color;
  ctx.fillText(text, cx, y + 0.5, Math.max(4, w - 8));
  ctx.restore();
  return { x0: x, x1: x + w, y0: top, y1: top + h, tip: label.tip };
}

function drawBattleRunCount(ctx, rec, cx, y, maxW) {
  if (!rec) return null;
  const parts = [
    { text: `▲${rec.up}`, color: '#22c55e' },
    { text: `▼${rec.down}`, color: '#ef4444' },
  ];
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - maxW / 2, y - 8, maxW, 16);
  ctx.clip();
  ctx.font = '700 10px JetBrains Mono, monospace';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const gap = 6;
  const widths = parts.map((part) => ctx.measureText(part.text).width);
  const total = widths[0] + gap + widths[1];
  let x = cx - Math.min(total, maxW) / 2;
  parts.forEach((part, i) => {
    ctx.fillStyle = part.color;
    ctx.fillText(part.text, x, y);
    x += widths[i] + gap;
  });
  ctx.restore();
  return {
    x0: cx - maxW / 2,
    x1: cx + maxW / 2,
    y0: y - 8,
    y1: y + 8,
    tip: `Upside battles ${rec.up}\nDownside battles ${rec.down}\nA battle starts each time the stronger side changes while this candle is open.`,
  };
}

function drawBarStrategyTitle(ctx, story, cx, maxW) {
  if (!story) return;
  const title = story.line1 || '';
  const sub = story.line2 || '';
  const maxTextW = Math.max(72, Math.min(maxW, 132));
  const top = 14;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const drawLine = (text, y, font, color) => {
    if (!text) return;
    ctx.font = font;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.lineJoin = 'round';
    ctx.strokeText(text, cx, y, maxTextW);
    ctx.fillStyle = color;
    ctx.fillText(text, cx, y, maxTextW);
  };
  drawLine(story.badge, top, 'bold 11px Inter, system-ui, sans-serif', story.color);
  drawLine(title, top + 15, '600 11px Inter, system-ui, sans-serif', '#f4f6f9');
  if (sub) drawLine(sub, top + 29, '500 10px Inter, system-ui, sans-serif', '#c5ccd6');
  ctx.restore();
}

const PATTERN_LABEL_NAMES = {
  BUYER_IN_CONTROL: 'Buyer In Control',
  SELLER_IN_CONTROL: 'Seller In Control',
  STOP_HUNT_LOW: 'Stop Hunt Low',
  STOP_HUNT_HIGH: 'Stop Hunt High',
  BUYER_ABSORBED: 'Buyer Absorbed',
  SELLER_ABSORBED: 'Seller Absorbed',
  ASKS_PULLED: 'Asks Pulled',
  BIDS_PULLED: 'Bids Pulled',
  ASKS_CONSUMED: 'Asks Consumed',
  BIDS_CONSUMED: 'Bids Consumed',
  HELD_SUPPORT: 'Held Support',
  REJECTED_RESISTANCE: 'Rejected Resistance',
  BALANCED: 'Balanced',
  UNCLEAR: 'Unclear',
  NONE: 'None',
  UNCLASSIFIED: 'Unclassified',
  OTHER: 'Other',
};

const PATTERN_FULL_NAMES = {
  BR: 'bullish reversal',
  ER: 'bearish reversal',
  BC: 'bullish continuation',
  SC: 'bearish continuation',
  FB: 'failed bearish reversal',
  FU: 'failed bullish reversal',
  BT: 'buyer trap',
  SR: 'seller trap',
  BULLISH_LIQUIDITY_REVERSAL: 'bullish reversal',
  BEARISH_LIQUIDITY_REVERSAL: 'bearish reversal',
  BULLISH_CONTINUATION: 'bullish continuation',
  BEARISH_CONTINUATION: 'bearish continuation',
  FAILED_BEARISH_REVERSAL: 'failed bearish reversal',
  FAILED_BULLISH_REVERSAL: 'failed bullish reversal',
  BUYER_TRAP_FORMING: 'buyer trap',
  SELLER_TRAP_FORMING: 'seller trap',
};

function patternFullName(marker) {
  if (!marker) return '';
  return (
    PATTERN_FULL_NAMES[marker.badge] ||
    PATTERN_FULL_NAMES[marker.id] ||
    String(marker.title || marker.badge || '').toLowerCase()
  );
}

function patternStatusLabel(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'FORMING' || s === 'PREVIEW') return 'FORMING';
  if (s === 'CONFIRMED') return 'CONFIRMED';
  if (s === 'FAILED') return 'FAILED';
  if (s === 'EXPIRED') return 'EXPIRED';
  return String(status || '').toUpperCase();
}

function patternProgressPct(marker) {
  const n = Number(marker?.progress);
  if (!Number.isFinite(n)) return null;
  if (n <= 1) return Math.round(n * 100);
  return Math.round(n);
}

function titleCaseName(name) {
  if (!name) return '';
  return String(name).replace(/\b\w/g, (c) => c.toUpperCase());
}

function pct1(p) {
  const n = Number(p);
  if (!Number.isFinite(n)) return '—';
  const pct = n <= 1 ? n * 100 : n;
  return `${Math.round(pct)}%`;
}

function patternHudText(marker) {
  const name = patternFullName(marker);
  const st = patternStatusLabel(marker.status);
  const statusBit = name.includes('still forming') ? '' : `  ${st}`;
  return `${name}${statusBit}  ${Math.round(marker.confidence ?? 0)}%`;
}

function patternStoreKey(symbol, tf = chartTfMinutes, exchange = selectedExchange) {
  return historyKey(symbol, tf, exchange);
}



function placePatternTip(tip, event) {
  tip.style.position = 'fixed';
  const k = zoomOf(event.currentTarget) || 1;
  const maxX = window.innerWidth / k - 250;
  const maxY = window.innerHeight / k - 36;
  tip.style.left = `${Math.max(8, Math.min(event.clientX / k + 14, maxX))}px`;
  tip.style.top = `${Math.max(8, Math.min(event.clientY / k + 16, maxY))}px`;
}

function showPatternTip(symbol, event) {
  const view = fpViews.get(symbol);
  const tip = view?.card?.querySelector('[data-fp-pattern-tip]');
  if (!view || !tip) return;
  const canvas = event.currentTarget || view.canvas;
  const onTime = canvas === view.timeCanvas;
  const onFoot = canvas === view.footCanvas || onTime;
  if (onTime) {
    tip.classList.add('hidden');
    return;
  }
  const rect = canvas.getBoundingClientRect();
  const k = zoomOf(canvas);
  const x = (event.clientX - rect.left) / k;
  const y = (event.clientY - rect.top) / k;

  const microList = onFoot ? (view.footHits ?? []) : (view.microHits ?? []);
  const microHit = microList.find((h) => x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1);
  if (microHit?.tip) {
    tip.classList.remove('hidden');
    tip.innerHTML = `<pre style="margin:0;white-space:pre-wrap;font:11px JetBrains Mono,monospace">${escapeHtml(microHit.tip)}</pre>`;
    placePatternTip(tip, event);
    return;
  }

  if (onFoot) {
    tip.classList.add('hidden');
    return;
  }
  const hit = (view.patternHits ?? []).find((h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h);
  if (!hit?.marker) {
    const disHit = (view.disHits ?? []).find((h) => x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1);
    if (disHit?.tip) {
      tip.classList.remove('hidden');
      tip.innerHTML = `<pre style="margin:0;white-space:pre-wrap;font:11px JetBrains Mono,monospace">${escapeHtml(disHit.tip)}</pre>`;
      placePatternTip(tip, event);
      return;
    }
    const stHit = (view.stermHits ?? []).find((h) => x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1);
    if (stHit?.tip) {
      tip.classList.remove('hidden');
      tip.innerHTML = `<pre style="margin:0;white-space:pre-wrap;font:11px JetBrains Mono,monospace">${escapeHtml(stHit.tip)}</pre>`;
      placePatternTip(tip, event);
      return;
    }
    tip.classList.add('hidden');
    return;
  }
  const m = hit.marker;
  const seq = (m.matchedLabels ?? []).map((l) => PATTERN_LABEL_NAMES[l] || l).join(' → ');
  const status = patternStatusLabel(m.status);
  tip.classList.remove('hidden');
  tip.innerHTML = `<strong>${escapeHtml(patternFullName(m) || m.title || m.id)}</strong>
    <span>Status: ${escapeHtml(status)}</span>
    <span>Progress: ${patternProgressPct(m) ?? '—'}%</span>
    <span>Pattern confidence: ${Math.round(m.confidence ?? 0)}%</span>
    <span>Sequence: ${escapeHtml(seq)}</span>
    <span>Bars: ${m.barsUsed ?? '—'} · ${m.stage ?? '?'}/${m.totalStages ?? '?'}</span>`;
  placePatternTip(tip, event);
}

function hidePatternTip(symbol) {
  const view = fpViews.get(symbol);
  view?.card?.querySelector('[data-fp-pattern-tip]')?.classList.add('hidden');
}

function priceFromChartY(scale, y) {
  if (!scale || y == null || !Number.isFinite(y)) return null;
  if (y < scale.topPad || y > scale.topPad + scale.chartH) return null;
  const price = scale.globalHigh - ((y - scale.topPad) / scale.chartH) * scale.priceRange;
  return Number.isFinite(price) ? price : null;
}

function updatePriceHover(symbol, event) {
  const view = fpViews.get(symbol);
  if (!view || event.currentTarget !== view.canvas) return;
  const rect = view.canvas.getBoundingClientRect();
  view.hoverY = (event.clientY - rect.top) / zoomOf(view.canvas);
  drawPriceHover(symbol);
}

function clearPriceHover(symbol) {
  const view = fpViews.get(symbol);
  if (!view) return;
  view.hoverY = null;
  drawPriceHover(symbol);
}

function drawPriceHover(symbol) {
  const view = fpViews.get(symbol);
  const canvas = view?.hoverCanvas;
  const ctx = view?.hoverCtx;
  if (!canvas || !ctx) return;
  const W = canvas.width / devicePixelRatio;
  const H = canvas.height / devicePixelRatio;
  ctx.clearRect(0, 0, W, H);
  const scale = view.priceScale;
  const price = priceFromChartY(scale, view.hoverY);
  if (price == null) return;
  const y = view.hoverY;
  const label = fmtPriceAxis(price);
  ctx.save();
  ctx.strokeStyle = 'rgba(226, 232, 240, 0.7)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(scale.leftPad, y);
  ctx.lineTo(scale.plotRight + scale.railW, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = 'bold 11px JetBrains Mono, monospace';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(label).width;
  const bh = 16;
  const boxW = Math.max(tw + 10, 52);
  const boxX = W - boxW - 3;
  const boxY = Math.max(scale.topPad, Math.min(y - bh / 2, scale.topPad + scale.chartH - bh));
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(boxX, boxY, boxW, bh);
  ctx.fillStyle = '#0d1117';
  ctx.fillText(label, boxX + boxW - 5, boxY + bh / 2);
  ctx.restore();
}

function applyPatternSnapshot(ev) {
  if (!ev?.symbol || (ev.market && ev.market !== footprintMarket())) return;
  const tfName = tfShort(chartTfMinutes);
  const row = (ev.snapshots ?? []).find((s) => s.timeframe === tfName);
  if (!row) return;
  const key = patternStoreKey(ev.symbol);
  const prev = fpPatternStore[key] ?? { markers: [] };
  const incoming = row.markers ?? [];
  const confirmedIncoming = incoming.filter((m) => m.status === 'CONFIRMED');
  const rest = (prev.markers ?? []).filter((m) => {
    if (m.status !== 'CONFIRMED') return false;
    return !confirmedIncoming.some((c) => c.id === m.id && c.t === m.t);
  });
  fpPatternStore[key] = {
    currentLabel: row.currentLabel ?? prev.currentLabel,
    primary: row.primary ?? prev.primary,
    currentPattern: row.currentPattern ?? prev.currentPattern,
    nextState: row.nextState ?? prev.nextState,
    markers: [...rest, ...incoming],
  };
  scheduleDraw(ev.symbol);
}

function ingestPatternAlert(_alert) {
  // Pattern labels stay on the chart. They do not push an entry.
}

const patternRefreshAt = {};

function fpBarToWire(bar) {
  const lv = [];
  if (bar.levels) {
    for (const lvRow of bar.levels.values()) lv.push([lvRow.price, lvRow.buy, lvRow.sell]);
  }
  return {
    t: bar.time, o: bar.open, h: bar.high, l: bar.low, c: bar.close,
    tb: bar.totalBuy ?? 0, ts: bar.totalSell ?? 0, n: 0,
    lv,
  };
}

async function refreshPatternMarkers(symbol, force = false) {
  const now = Date.now();
  if (!force && now - (patternRefreshAt[symbol] ?? 0) < 8_000) return;
  patternRefreshAt[symbol] = now;
  const bars = footprintBars(symbol);
  if (bars.length < 3) return;
  const lastIsLive = bars[bars.length - 1]?.time === fpCandleTime(Date.now(), chartTfMinutes);
  const payload = {
    symbol,
    tf: chartTfMinutes,
    market: footprintMarket(),
    lastIsLive,
    bars: bars.slice(-300).map(fpBarToWire),
  };
  try {
    let data;
    if (window.__ORDERFLOW_USE_CLIENT__ && window.OrderFlowClient?.recognizePatterns) {
      data = window.OrderFlowClient.recognizePatterns(payload);
    } else {
      const res = await fetch('/api/patterns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return;
      data = await res.json();
    }
    if (!data || data.error) return;
    fpPatternStore[patternStoreKey(symbol)] = {
      currentLabel: data.currentLabel ?? null,
      primary: data.primary ?? null,
      currentPattern: data.currentPattern ?? null,
      nextState: data.nextState ?? null,
      markers: data.markers ?? [],
    };
    scheduleDraw(symbol);
  } catch {
    /* live chart still works without markers */
  }
}

function drawBattleHud(ctx, leftPad, plotRight, symbol = selectedSymbol) {
  ctx.font = 'bold 10px JetBrains Mono, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  let text;
  let color = '#8b949e';
  if (isSpotView()) {
    const snap = spotFlowBySymbol[symbol];
    const w = snap ? spotWindow(snap) : null;
    if (w) {
      color = w.flow?.includes('BUY') ? '#22c55e' : w.flow?.includes('SELL') ? '#ef4444' : '#8b949e';
      text = `${(w.flow ?? 'BALANCED').replace(/_/g, ' ')}  ·  Δ ${fmtUsd(w.delta)}`;
    } else {
      text = 'Spot flow waiting…';
    }
  } else {
    const b = liveFlowBattle(symbol);
    if (b?.winner?.winner) {
      const w = b.winner.winner;
      color = w.includes('PASSIVE_SELL') ? '#fbbf24'
        : w.includes('PASSIVE_BUY') ? '#60a5fa'
        : w.includes('AGGRESSIVE_BUY') ? '#22c55e'
        : w.includes('AGGRESSIVE_SELL') ? '#ef4444'
        : '#8b949e';
      text = battleLabel(w);
    } else {
      text = 'Flow battle waiting…';
    }
  }
  ctx.fillStyle = 'rgba(13, 17, 23, 0.88)';
  ctx.fillRect(leftPad, 18, Math.min(plotRight - leftPad, 420), 14);
  ctx.fillStyle = color;
  ctx.fillText(text, leftPad + 4, 25);
}

function fmtPriceAxis(p) {
  if (p >= 100) return p.toFixed(2);
  if (p >= 1) return p.toFixed(3);
  return p.toFixed(5);
}

/**
 * Signed body displacement + range + body efficiency.
 * Displacement = close − open (never high − low).
 */
function computeBarDisplacement(bar, atr = null, neutralBps = 1) {
  const open = Number(bar?.open);
  const high = Number(bar?.high);
  const low = Number(bar?.low);
  const close = Number(bar?.close);
  if (![open, high, low, close].every(Number.isFinite) || open <= 0) {
    return {
      displacementRaw: 0,
      displacementPct: 0,
      displacementBps: 0,
      rangeRaw: 0,
      rangeBps: 0,
      bodyEfficiency: 0,
      displacementATR: null,
      direction: 'NEUTRAL',
    };
  }
  const displacementRaw = close - open;
  const displacementBps = (displacementRaw / open) * 10_000;
  const rangeRaw = Math.max(0, high - low);
  const rangeBps = (rangeRaw / open) * 10_000;
  const bodyEfficiency = Math.abs(displacementRaw) / Math.max(rangeRaw, 1e-12);
  let direction = 'NEUTRAL';
  if (displacementBps > neutralBps) direction = 'BULLISH';
  else if (displacementBps < -neutralBps) direction = 'BEARISH';
  return {
    displacementRaw,
    displacementPct: (displacementRaw / open) * 100,
    displacementBps,
    rangeRaw,
    rangeBps,
    bodyEfficiency: Math.min(1, Math.max(0, bodyEfficiency)),
    displacementATR: atr != null && atr > 0 ? displacementRaw / atr : null,
    direction,
  };
}

function barFlowQuality(bar) {
  if (bar?.flowQuality) return bar.flowQuality;
  const buy = bar?.totalBuy ?? 0;
  const sell = bar?.totalSell ?? 0;
  if (buy + sell <= 0) return 'UNAVAILABLE';
  if (bar?.hasFootprint === false) return 'PARTIAL';
  return 'GOOD';
}

function utcDayStartSec(barTimeSec) {
  const d = new Date(barTimeSec * 1000);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000;
}

/** Default chart CVD reset: UTC day (= SESSION for 24/7 crypto). */
const CVD_RESET_MODE = 'UTC_DAY';

/**
 * Annotate bars with displacement + CVD. Oldest → newest. No lookahead.
 * UNAVAILABLE flow contributes 0 delta (does not fabricate sides).
 */
function annotateBarsDisplacementCvd(bars, { lastIsLive = false, resetMode = CVD_RESET_MODE } = {}) {
  let cvd = 0;
  let cvdStart = bars[0]?.time ?? null;
  let prevTime = null;
  const out = [];
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    const quality = barFlowQuality(bar);
    if (
      (resetMode === 'UTC_DAY' || resetMode === 'SESSION') &&
      (prevTime == null || utcDayStartSec(bar.time) !== utcDayStartSec(prevTime))
    ) {
      cvd = 0;
      cvdStart = bar.time;
    } else if (resetMode === 'FROM_LOADED_HISTORY' && i === 0) {
      cvd = 0;
      cvdStart = bar.time;
    }
    const buy = bar.totalBuy ?? 0;
    const sell = bar.totalSell ?? 0;
    const delta = quality === 'UNAVAILABLE' ? 0 : buy - sell;
    cvd += delta;
    const disp = computeBarDisplacement(bar);
    out.push({
      ...disp,
      aggressiveBuy: buy,
      aggressiveSell: sell,
      delta,
      cvd,
      cvdChange: delta,
      dataQuality: quality,
      cvdResetMode: resetMode,
      cvdStartTimestamp: cvdStart,
      incomplete: lastIsLive && i === bars.length - 1,
      time: bar.time,
    });
    prevTime = bar.time;
  }
  return out;
}

/** Close versus the previous candle's close, as a share of that close. */
function closeVsPrevRatio(close, prevClose) {
  const c = Number(close);
  const p = Number(prevClose);
  if (!Number.isFinite(c) || !Number.isFinite(p) || !(p > 0)) return null;
  return (c - p) / p;
}

function formatCloseVsPrev(ratio) {
  if (!Number.isFinite(ratio)) return '—';
  const pct = ratio * 100;
  if (Math.abs(pct) < 0.005) return '0%';
  const sign = pct > 0 ? '+' : '−';
  const abs = Math.abs(pct);
  const digits = abs >= 10 ? 1 : 2;
  return `${sign}${abs.toFixed(digits)}%`;
}

const DELTA_PROGRESS_CFG = {
  deltaLookback: 50,
  minHistory: 20,
  extremePercentile: 95,
  strongPercentile: 80,
  weakPercentile: 20,
  flatRatioPct: 2,
  minEffortRatioPct: 15,
  atrLookback: 14,
  minAtrBars: 5,
  lowProgressAtr: 0.1,
  highProgressAtr: 0.3,
  effortResponseProgressFloor: 0.01,
  responseEffortDeltaFloor: 1,
  effortResponseHighPercentile: 80,
  effortResponseLowPercentile: 20,
};
const DELTA_LABEL_LINE_H = 11;
const FP_DELTA_PROGRESS_KEY = 'fpDeltaProgressMode';

const DELTA_PROGRESS_MODES = ['METRICS', 'COMPACT', 'EFFORT_RESPONSE', 'OFF'];

function readDeltaProgressMode() {
  const saved = localStorage.getItem(FP_DELTA_PROGRESS_KEY);
  return DELTA_PROGRESS_MODES.includes(saved) ? saved : 'METRICS';
}

let fpDeltaProgressMode = readDeltaProgressMode();

function applyDeltaProgressMode(mode = fpDeltaProgressMode) {
  fpDeltaProgressMode = DELTA_PROGRESS_MODES.includes(mode) ? mode : 'METRICS';
  localStorage.setItem(FP_DELTA_PROGRESS_KEY, fpDeltaProgressMode);
  const select = document.getElementById('fp-delta-progress-select');
  if (select && select.value !== fpDeltaProgressMode) select.value = fpDeltaProgressMode;
  resizeAllFpViews();
}

function priorAtrJs(bars, index, lookback, minBars) {
  if (index < 1) return null;
  const start = Math.max(1, index - lookback);
  let sum = 0;
  let n = 0;
  for (let i = start; i < index; i++) {
    const high = Number(bars[i].high);
    const low = Number(bars[i].low);
    const prevClose = Number(bars[i - 1]?.close);
    if (![high, low].every(Number.isFinite) || high < low) continue;
    const hl = high - low;
    const tr = Number.isFinite(prevClose)
      ? Math.max(hl, Math.abs(high - prevClose), Math.abs(low - prevClose))
      : hl;
    sum += tr;
    n += 1;
  }
  if (n < minBars) return null;
  const atr = sum / n;
  return atr > 0 ? atr : null;
}

function effortResponseRatioJs(absoluteDelta, directionalProgressATR, progressFloor) {
  if (!(absoluteDelta >= 0) || !Number.isFinite(absoluteDelta)) return null;
  if (directionalProgressATR == null || !Number.isFinite(directionalProgressATR)) return null;
  const floor = progressFloor > 0 && Number.isFinite(progressFloor) ? progressFloor : 0.01;
  const ratio = absoluteDelta / Math.max(Math.abs(directionalProgressATR), floor);
  return Number.isFinite(ratio) ? ratio : null;
}

function responseEffortRatioJs(absoluteDelta, directionalProgressATR, deltaFloor) {
  if (!(absoluteDelta >= 0) || !Number.isFinite(absoluteDelta)) return null;
  if (directionalProgressATR == null || !Number.isFinite(directionalProgressATR)) return null;
  const floor = deltaFloor > 0 && Number.isFinite(deltaFloor) ? deltaFloor : 1;
  const ratio = Math.abs(directionalProgressATR) / Math.max(absoluteDelta, floor);
  return Number.isFinite(ratio) ? ratio : null;
}

function candleBodyPctJs(open, close) {
  if (![open, close].every(Number.isFinite) || close <= 0) return null;
  const pct = (Math.abs(close - open) / close) * 100;
  return Number.isFinite(pct) ? pct : null;
}

const ABSORPTION_BODY_FLOOR_PCT = 0.01;

function absorptionBodyRatioJs(bodyPct, deltaRatioPct, bodyFloorPct = ABSORPTION_BODY_FLOOR_PCT) {
  if (bodyPct == null || !Number.isFinite(bodyPct)) return null;
  if (deltaRatioPct == null || !Number.isFinite(deltaRatioPct)) return null;
  const floor = bodyFloorPct > 0 && Number.isFinite(bodyFloorPct) ? bodyFloorPct : ABSORPTION_BODY_FLOOR_PCT;
  const denom = Math.max(bodyPct, floor);
  const ratio = Math.abs(deltaRatioPct) / denom;
  return Number.isFinite(ratio) ? ratio : null;
}

function bodyEffortRatioJs(bodyPct, deltaRatioPct, deltaRatioFloorPct = 1) {
  if (bodyPct == null || !Number.isFinite(bodyPct)) return null;
  if (deltaRatioPct == null || !Number.isFinite(deltaRatioPct)) return null;
  const floor = deltaRatioFloorPct > 0 && Number.isFinite(deltaRatioFloorPct) ? deltaRatioFloorPct : 1;
  const denom = Math.max(Math.abs(deltaRatioPct), floor);
  const ratio = bodyPct / denom;
  return Number.isFinite(ratio) ? ratio : null;
}

function medianOfJs(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const RESPONSE_GOT_PCT_CAP = 250;

function expectedProgressFromEffortJs(absoluteDelta, priors, minPeers = 5, minExpectedAtr = 0.1) {
  if (!(absoluteDelta > 0) || !Number.isFinite(absoluteDelta)) return null;
  const lo = absoluteDelta * 0.5;
  const hi = absoluteDelta * 2;
  const peers = [];
  const efficiencies = [];
  for (const prior of priors) {
    if (prior.absoluteDelta == null || prior.directionalProgressATR == null) continue;
    if (!(prior.directionalProgressATR > 0)) continue;
    if (prior.responseEffortRatio != null && Number.isFinite(prior.responseEffortRatio) && prior.responseEffortRatio > 0) {
      efficiencies.push(prior.responseEffortRatio);
    }
    if (prior.absoluteDelta >= lo && prior.absoluteDelta <= hi) {
      peers.push(prior.directionalProgressATR);
    }
  }
  let expected = null;
  if (peers.length >= minPeers) expected = medianOfJs(peers);
  else {
    const eff = medianOfJs(efficiencies);
    if (eff == null || !(eff > 0) || efficiencies.length < minPeers) return null;
    expected = absoluteDelta * eff;
  }
  if (expected == null || !Number.isFinite(expected) || !(expected > 0)) return null;
  const floor = minExpectedAtr > 0 && Number.isFinite(minExpectedAtr) ? minExpectedAtr : 0.1;
  return Math.max(expected, floor);
}

function responseGotPctOfJs(directionalProgressATR, priceProgressState, expectedProgressATR, cap = RESPONSE_GOT_PCT_CAP) {
  if (expectedProgressATR == null || !(expectedProgressATR > 0) || !Number.isFinite(expectedProgressATR)) return null;
  if (directionalProgressATR == null || !Number.isFinite(directionalProgressATR)) return null;
  if (priceProgressState === 'AGAINST_AGGRESSION') return 0;
  const raw = Math.round((Math.abs(directionalProgressATR) / expectedProgressATR) * 100);
  const limit = cap > 0 && Number.isFinite(cap) ? cap : RESPONSE_GOT_PCT_CAP;
  return Math.min(limit, raw);
}

function responseEffortStateFromJs(effortResponseState) {
  if (effortResponseState === 'HIGH') return 'LOW';
  if (effortResponseState === 'LOW') return 'HIGH';
  return effortResponseState;
}

function annotateDeltaProgress(bars, { lastIsLive = false } = {}) {
  const cfg = DELTA_PROGRESS_CFG;
  const absHistory = bars.map((bar) => {
    const quality = barFlowQuality(bar);
    if (quality === 'UNAVAILABLE' || quality === 'STALE') return null;
    const buy = Math.max(0, Number(bar.totalBuy) || 0);
    const sell = Math.max(0, Number(bar.totalSell) || 0);
    if (!(buy + sell > 0)) return null;
    return Math.abs(buy - sell);
  });
  const drafts = bars.map((bar, index) => {
    const incomplete = lastIsLive && index === bars.length - 1;
    const quality = barFlowQuality(bar);
    const empty = {
      time: bar.time,
      delta: null,
      absoluteDelta: null,
      deltaStrengthPercentile: null,
      deltaStrengthState: 'UNAVAILABLE',
      deltaSide: 'NONE',
      deltaRatioPercent: null,
      directionalProgressATR: null,
      priceProgressState: 'UNAVAILABLE',
      effortResultState: 'INSUFFICIENT',
      effortResponseRatio: null,
      effortResponsePercentile: null,
      effortResponseState: 'UNAVAILABLE',
      responseEffortRatio: null,
      responseEffortPercentile: null,
      responseEffortState: 'UNAVAILABLE',
      expectedProgressATR: null,
      responseGotPct: null,
      candleBodyPct: null,
      absorptionBodyRatio: null,
      bodyEffortRatio: null,
      absorptionBodyPercentile: null,
      absorptionEffortResponseState: 'UNAVAILABLE',
      absorptionResponseEffortState: 'UNAVAILABLE',
      dataQuality: quality === 'STALE' ? 'STALE' : 'UNAVAILABLE',
      incomplete,
    };
    if (quality === 'UNAVAILABLE' || quality === 'STALE') return empty;
    const buy = Math.max(0, Number(bar.totalBuy) || 0);
    const sell = Math.max(0, Number(bar.totalSell) || 0);
    const total = buy + sell;
    if (!(total > 0)) return empty;
    const delta = buy - sell;
    const ratio = (delta / total) * 100;
    const from = Math.max(0, index - cfg.deltaLookback);
    const prior = [];
    for (let j = from; j < index; j++) if (absHistory[j] != null) prior.push(absHistory[j]);
    let percentile = null;
    if (prior.length >= cfg.minHistory) {
      let le = 0;
      const absDelta = Math.abs(delta);
      for (const sample of prior) if (sample <= absDelta) le += 1;
      percentile = (le / prior.length) * 100;
    }
    const deltaStrengthState = percentile == null
      ? 'INSUFFICIENT_DATA'
      : percentile >= cfg.extremePercentile
        ? 'EXTREME'
        : percentile >= cfg.strongPercentile
          ? 'STRONG'
          : percentile < cfg.weakPercentile
            ? 'WEAK'
            : 'NORMAL';
    const deltaSide = Math.abs(ratio) < cfg.flatRatioPct ? 'NONE' : delta > 0 ? 'BUY' : delta < 0 ? 'SELL' : 'NONE';
    const ohlcOk = [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) && bar.open > 0 && bar.high >= bar.low;
    const atr = ohlcOk ? priorAtrJs(bars, index, cfg.atrLookback, cfg.minAtrBars) : null;
    const disp = ohlcOk ? computeBarDisplacement(bar, atr) : null;
    let directionalProgressATR = null;
    let priceProgressState = 'UNAVAILABLE';
    if (!ohlcOk) priceProgressState = 'UNAVAILABLE';
    else if (atr == null) priceProgressState = 'INSUFFICIENT_DATA';
    else if (disp?.displacementATR == null) priceProgressState = 'UNAVAILABLE';
    else {
      const sign = delta > 0 ? 1 : delta < 0 ? -1 : 0;
      directionalProgressATR = sign * disp.displacementATR;
      const abs = Math.abs(directionalProgressATR);
      const mag = abs <= cfg.lowProgressAtr ? 'LOW_PROGRESS' : abs <= cfg.highProgressAtr ? 'MODERATE_PROGRESS' : 'HIGH_PROGRESS';
      priceProgressState = directionalProgressATR < 0 ? 'AGAINST_AGGRESSION' : mag;
    }
    const strong = deltaStrengthState === 'STRONG' || deltaStrengthState === 'EXTREME';
    let effortResultState = 'INSUFFICIENT';
    if (strong && directionalProgressATR != null) {
      if (Math.abs(ratio) < cfg.minEffortRatioPct || deltaSide === 'NONE') effortResultState = 'NEUTRAL';
      else {
        const withMove = directionalProgressATR > cfg.lowProgressAtr;
        effortResultState = deltaSide === 'BUY'
          ? (withMove ? 'BUYERS_EFFECTIVE' : 'BUYER_NO_PROGRESS')
          : (withMove ? 'SELLERS_EFFECTIVE' : 'SELLER_NO_PROGRESS');
      }
    }
    const absoluteDelta = Math.abs(delta);
    const effortResponseRatio = effortResponseRatioJs(
      absoluteDelta,
      directionalProgressATR,
      cfg.effortResponseProgressFloor,
    );
    const responseEffortRatio = responseEffortRatioJs(
      absoluteDelta,
      directionalProgressATR,
      cfg.responseEffortDeltaFloor,
    );
    const bodyPct = candleBodyPctJs(bar.open, bar.close);
    const absorptionBodyRatio = absorptionBodyRatioJs(bodyPct, ratio);
    const bodyEffortRatio = bodyEffortRatioJs(bodyPct, ratio);
    return {
      time: bar.time,
      delta,
      absoluteDelta,
      deltaStrengthPercentile: percentile,
      deltaStrengthState,
      deltaSide,
      deltaRatioPercent: ratio,
      directionalProgressATR,
      priceProgressState,
      effortResultState,
      effortResponseRatio,
      effortResponsePercentile: null,
      effortResponseState: effortResponseRatio == null ? 'UNAVAILABLE' : 'INSUFFICIENT',
      responseEffortRatio,
      responseEffortPercentile: null,
      responseEffortState: responseEffortRatio == null ? 'UNAVAILABLE' : 'INSUFFICIENT',
      expectedProgressATR: null,
      responseGotPct: null,
      candleBodyPct: bodyPct,
      absorptionBodyRatio,
      bodyEffortRatio,
      absorptionBodyPercentile: null,
      absorptionEffortResponseState: absorptionBodyRatio == null ? 'UNAVAILABLE' : 'INSUFFICIENT',
      absorptionResponseEffortState: bodyEffortRatio == null ? 'UNAVAILABLE' : 'INSUFFICIENT',
      dataQuality: deltaStrengthState === 'INSUFFICIENT_DATA' || priceProgressState === 'INSUFFICIENT_DATA' ? 'INSUFFICIENT_DATA' : quality,
      incomplete,
    };
  });

  const ratioHistory = drafts.map((d) => d.effortResponseRatio);
  const absorptionHistory = drafts.map((d) => d.absorptionBodyRatio);
  const minExpectedPeers = Math.max(5, Math.min(8, Math.floor(cfg.minHistory / 4)));
  return drafts.map((draft, index) => {
    const from = Math.max(0, index - cfg.deltaLookback);
    const expectedProgressATR = draft.absoluteDelta == null
      ? null
      : expectedProgressFromEffortJs(
        draft.absoluteDelta,
        drafts.slice(from, index),
        minExpectedPeers,
        cfg.lowProgressAtr,
      );
    const responseGotPct = responseGotPctOfJs(
      draft.directionalProgressATR,
      draft.priceProgressState,
      expectedProgressATR,
    );
    const against = draft.priceProgressState === 'AGAINST_AGGRESSION';

    let absorptionBodyPercentile = null;
    let absorptionEffortResponseState = draft.absorptionBodyRatio == null ? 'UNAVAILABLE' : 'INSUFFICIENT';
    let absorptionResponseEffortState = draft.bodyEffortRatio == null ? 'UNAVAILABLE' : 'INSUFFICIENT';
    if (draft.absorptionBodyRatio != null) {
      const absPrior = [];
      for (let j = from; j < index; j++) if (absorptionHistory[j] != null) absPrior.push(absorptionHistory[j]);
      if (absPrior.length >= cfg.minHistory) {
        let le = 0;
        for (const sample of absPrior) if (sample <= draft.absorptionBodyRatio) le += 1;
        absorptionBodyPercentile = (le / absPrior.length) * 100;
      }
      if (against) absorptionEffortResponseState = 'AGAINST';
      else if (absorptionBodyPercentile != null) {
        absorptionEffortResponseState = absorptionBodyPercentile >= cfg.effortResponseHighPercentile
          ? 'HIGH'
          : absorptionBodyPercentile < cfg.effortResponseLowPercentile
            ? 'LOW'
            : 'NORMAL';
      }
      absorptionResponseEffortState = responseEffortStateFromJs(absorptionEffortResponseState);
    }

    const bodyFields = {
      expectedProgressATR,
      responseGotPct,
      absorptionBodyPercentile,
      absorptionEffortResponseState,
      absorptionResponseEffortState,
    };

    if (draft.effortResponseRatio == null) {
      return { ...draft, ...bodyFields };
    }
    const prior = [];
    for (let j = from; j < index; j++) if (ratioHistory[j] != null) prior.push(ratioHistory[j]);
    let erPercentile = null;
    if (prior.length >= cfg.minHistory) {
      let le = 0;
      for (const sample of prior) if (sample <= draft.effortResponseRatio) le += 1;
      erPercentile = (le / prior.length) * 100;
    }
    let effortResponseState = 'INSUFFICIENT';
    if (against) effortResponseState = 'AGAINST';
    else if (erPercentile != null) {
      effortResponseState = erPercentile >= cfg.effortResponseHighPercentile
        ? 'HIGH'
        : erPercentile < cfg.effortResponseLowPercentile
          ? 'LOW'
          : 'NORMAL';
    }
    return {
      ...draft,
      effortResponsePercentile: erPercentile,
      effortResponseState,
      responseEffortPercentile: erPercentile == null ? null : 100 - erPercentile,
      responseEffortState: responseEffortStateFromJs(effortResponseState),
      ...bodyFields,
    };
  });
}

function deltaProgressRows(result, mode, dense) {
  if (!result || mode === 'OFF') return [];
  const strengthWord = result.deltaStrengthState === 'EXTREME'
    ? (dense ? 'EXT' : 'EXTREME')
    : result.deltaStrengthState === 'STRONG'
      ? (dense ? 'STR' : 'STRONG')
      : result.deltaStrengthState === 'WEAK'
        ? 'WEAK'
        : result.deltaStrengthState === 'NORMAL'
          ? 'NORM'
          : null;
  const strength = strengthWord == null
    ? null
    : result.deltaSide === 'BUY'
      ? (dense ? `BΔ ${strengthWord}` : `BUY Δ ${strengthWord}`)
      : result.deltaSide === 'SELL'
        ? (dense ? `SΔ ${strengthWord}` : `SELL Δ ${strengthWord}`)
        : `Δ ${strengthWord}`;
  const ratio = result.deltaRatioPercent == null
    ? null
    : `ΔR ${result.deltaRatioPercent > 0 ? '+' : result.deltaRatioPercent < 0 ? '−' : ''}${Math.abs(result.deltaRatioPercent).toFixed(0)}%`;
  const tip = [
    'DELTA / PROGRESS',
    result.incomplete ? 'Live candle (provisional)' : 'Completed candle',
    '',
    `Delta: ${result.delta == null ? 'unavailable' : Math.round(result.delta)}`,
    `Strength: ${result.deltaStrengthState}${result.deltaStrengthPercentile == null ? '' : ` · ${result.deltaStrengthPercentile.toFixed(0)}th pct`}`,
    `Delta ratio: ${result.deltaRatioPercent == null ? 'unavailable' : `${result.deltaRatioPercent.toFixed(1)}%`}`,
    `Progress: ${result.directionalProgressATR == null ? 'unavailable' : `${result.directionalProgressATR.toFixed(3)} ATR`}`,
    `Progress state: ${result.priceProgressState}`,
    `Effort / result: ${result.effortResultState}`,
    `Effort÷Response: ${result.effortResponseState ?? 'UNAVAILABLE'}${result.effortResponsePercentile == null ? '' : ` · ${result.effortResponsePercentile.toFixed(0)}th pct`}${result.effortResponseRatio == null ? '' : ` · raw ${result.effortResponseRatio.toFixed(1)}`}`,
    `Response÷Effort: ${result.responseEffortState ?? 'UNAVAILABLE'}${result.responseEffortPercentile == null ? '' : ` · ${result.responseEffortPercentile.toFixed(0)}th pct`}${result.responseEffortRatio == null ? '' : ` · raw ${result.responseEffortRatio.toExponential(2)}`}`,
    `Size÷Effort: ${result.bodyEffortRatio == null ? 'unavailable' : result.bodyEffortRatio.toFixed(2)}`,
    '',
    'E/R HIGH = inefficient · R/E HIGH = efficient · AGST = price vs delta',
    'SZ/E = body% / max(|delta ratio %|, 1) · body only, no shadows',
    'No-progress is not a long or short, and not absorption by itself.',
  ].join('\n');
  const rows = [];
  if (mode === 'EFFORT_RESPONSE') {
    if (strengthWord) {
      const side = result.deltaSide === 'BUY' ? (dense ? 'B ' : 'BUY ') : result.deltaSide === 'SELL' ? (dense ? 'S ' : 'SELL ') : '';
      rows.push({ key: 'effortLevel', text: `${dense ? 'E' : 'EFFORT'} ${side}${strengthWord}`, priority: 100, tip });
    }
    const response = result.priceProgressState === 'HIGH_PROGRESS'
      ? 'HIGH'
      : result.priceProgressState === 'MODERATE_PROGRESS'
        ? (dense ? 'MOD' : 'MODERATE')
        : result.priceProgressState === 'LOW_PROGRESS'
          ? 'LOW'
          : result.priceProgressState === 'AGAINST_AGGRESSION'
            ? (dense ? 'AGST' : 'AGAINST')
            : null;
    if (response) rows.push({ key: 'response', text: `${dense ? 'R' : 'RESPONSE'} ${response}`, priority: 90, tip });
    const er = result.effortResponseState === 'LOW'
      ? (dense ? 'ER L' : 'E/R LOW')
      : result.effortResponseState === 'NORMAL'
        ? (dense ? 'ER N' : 'E/R NORM')
        : result.effortResponseState === 'HIGH'
          ? (dense ? 'ER H' : 'E/R HIGH')
          : result.effortResponseState === 'AGAINST'
            ? (dense ? 'ER AGST' : 'E/R AGST')
            : null;
    if (er) rows.push({ key: 'effortResponse', text: er, priority: 80, tip });
    const re = result.responseEffortState === 'LOW'
      ? (dense ? 'RE L' : 'R/E LOW')
      : result.responseEffortState === 'NORMAL'
        ? (dense ? 'RE N' : 'R/E NORM')
        : result.responseEffortState === 'HIGH'
          ? (dense ? 'RE H' : 'R/E HIGH')
          : result.responseEffortState === 'AGAINST'
            ? (dense ? 'RE AGST' : 'R/E AGST')
            : null;
    if (re) rows.push({ key: 'responseEffort', text: re, priority: 70, tip });
    return rows;
  }
  if (mode === 'COMPACT') {
    if (ratio) rows.push({ key: 'ratio', text: ratio, priority: 80, tip });
    if (!dense && strength && (result.deltaStrengthState === 'STRONG' || result.deltaStrengthState === 'EXTREME')) {
      rows.push({ key: 'strength', text: strength, priority: 60, tip });
    }
  } else {
    if (strength && (!dense || result.deltaStrengthState === 'STRONG' || result.deltaStrengthState === 'EXTREME')) {
      rows.push({ key: 'strength', text: strength, priority: 70, tip });
    }
    if (ratio) rows.push({ key: 'ratio', text: ratio, priority: 90, tip });
  }
  const order = { strength: 0, ratio: 1 };
  return rows.sort((a, b) => b.priority - a.priority).slice(0, dense ? 2 : 5).sort((a, b) => order[a.key] - order[b.key]);
}

function drawDeltaProgressLabels(ctx, result, cx, footY, maxW) {
  const dense = maxW < 46;
  const rows = deltaProgressRows(result, fpDeltaProgressMode, dense);
  if (!rows.length) return null;
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let top = null;
  let bottom = null;
  let yCursor = footY + DELTA_LABEL_FIRST_OFFSET;
  rows.forEach((row) => {
    // ΔR (and strength) — larger / heavier; other rows stay compact
    const isDeltaMetric = row.key === 'ratio' || row.key === 'strength';
    const isEffortResponse = row.key === 'effortLevel' || row.key === 'response' || row.key === 'effortResponse' || row.key === 'responseEffort';
    const fontPx = isDeltaMetric ? (dense ? 13 : 15) : isEffortResponse ? (dense ? 10 : 11) : (dense ? 8 : 9);
    const fontWt = isDeltaMetric ? 800 : isEffortResponse ? 700 : 600;
    const lineH = isDeltaMetric ? DELTA_LABEL_LINE_H + 5 : isEffortResponse ? DELTA_LABEL_LINE_H + 3 : DELTA_LABEL_LINE_H;
    ctx.font = `${fontWt} ${fontPx}px JetBrains Mono, monospace`;
    const y = yCursor;
    yCursor += lineH;
    top = top == null ? y - 7 : top;
    bottom = y + 7;
    const color = row.key === 'effortResponse'
      ? (result.effortResponseState === 'LOW' ? '#86efac'
        : result.effortResponseState === 'HIGH' || result.effortResponseState === 'AGAINST' ? '#fca5a5'
          : result.effortResponseState === 'NORMAL' ? '#fbbf24'
            : '#94a3b8')
      : row.key === 'responseEffort'
        ? (result.responseEffortState === 'HIGH' ? '#86efac'
          : result.responseEffortState === 'LOW' || result.responseEffortState === 'AGAINST' ? '#fca5a5'
            : result.responseEffortState === 'NORMAL' ? '#fbbf24'
              : '#94a3b8')
      : row.key === 'progress' || row.key === 'response'
          ? (result.directionalProgressATR < 0 ? '#fca5a5' : result.priceProgressState === 'LOW_PROGRESS' ? '#fbbf24' : '#86efac')
          : result.deltaSide === 'SELL' || (result.deltaRatioPercent ?? 0) < 0
            ? '#fca5a5'
            : result.deltaSide === 'BUY' || (result.deltaRatioPercent ?? 0) > 0
              ? '#86efac'
              : '#94a3b8';
    ctx.lineWidth = isDeltaMetric ? 4 : 3;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.8)';
    ctx.strokeText(row.text, cx, y, maxW);
    ctx.fillStyle = color;
    ctx.globalAlpha = result.incomplete ? 0.7 : 1;
    ctx.fillText(row.text, cx, y, maxW);
    ctx.globalAlpha = 1;
  });
  ctx.restore();
  return {
    x0: cx - maxW / 2,
    x1: cx + maxW / 2,
    y0: top,
    y1: bottom,
    tip: rows[0]?.tip || '',
  };
}

function syncFootPane(view, open) {
  const pane = view?.footPane || view?.footCanvas?.closest('[data-fp-foot]');
  if (!pane || pane.classList.contains('is-open') === open) return false;
  pane.classList.toggle('is-open', open);
  return true;
}

/* ─────────────── STERM overlay (research; not a validated signal) ─────────────── */

function stermStateOf(ann) {
  const s = String(ann?.primaryShort || '').replace(/\?/g, '').trim();
  return s || 'NONE';
}

function runSterm(symbol, bars, bucket, microByTime, nowBucket) {
  if (fpStermMode === 'OFF' || !bars.length) return null;
  const key = `${symbol}|${chartTfMinutes}|${selectedExchange}|${footprintMarket()}`;
  let eng = stermEngines.get(key);
  if (!eng) {
    eng = new StermEngine();
    stermEngines.set(key, eng);
  }
  const provisionalLast = bars[bars.length - 1].time === nowBucket;
  const rows = eng.compute(bars, bucket, { provisionalLast });
  const forecasts = transitionForecasts(bars.map((b) => stermStateOf(microByTime.get(b.time))), { provisionalLast });
  return { rows, forecasts, mode: fpStermMode };
}

const STERM_COLORS = {
  MEMORY: { pos: [45, 212, 191], neg: [244, 114, 182] },   // net buy memory teal / net sell memory pink
  SURPRISE: { pos: [56, 189, 248], neg: [251, 146, 60] },  // closed above / below expected
  ABSORB: { pos: [56, 189, 248], neg: [251, 191, 36] },    // support (sell-abs) / resistance (buy-abs)
};

function stermFmt(n, d = 2) {
  if (n == null || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toFixed(d)}`;
}

/** Per-row field for one column, as Map(row → { v ∈ [−1,1], a ∈ [0,1], tip }). */
function stermField(run, idx, rowsInView, bucket) {
  const r = run.rows[idx];
  const out = new Map();
  if (!r) return out;
  if (run.mode === 'SURPRISE') {
    for (const lv of r.levels) {
      if (lv.U == null) continue;
      out.set(lv.row, {
        v: Math.max(-1, Math.min(1, lv.U / 1.5)),
        a: Math.min(1, Math.abs(lv.U) / 1.5),
        tip: `STERM surprise @ ${fmtPriceAxis(lv.price)}\n` +
          `effort E ${stermFmt(lv.E)} · vol ${fmtVolShort(lv.V)}\n` +
          `response R ${stermFmt(lv.R)} ATR (close vs level)\n` +
          `expected R̂ ${stermFmt(lv.Rexp)} · unexpected U ${stermFmt(lv.U)}\n` +
          `buy-abs ${lv.buyAbs.toFixed(2)} · sell-abs ${lv.sellAbs.toFixed(2)}\n` +
          `(proxy from candle close; not confirmed absorption)`,
      });
    }
    return out;
  }
  const mem = r.memory;
  const num = new Map();
  const den = new Map();
  for (const [row, v] of mem) {
    if (run.mode === 'MEMORY') {
      num.set(row, v[MEM.buy] - v[MEM.sell]);
      den.set(row, v[MEM.buy] + v[MEM.sell]);
    } else {
      // Sell-absorption (buyers defended below) = +, buy-absorption (sellers defended above) = −
      num.set(row, v[MEM.sellAbs] - v[MEM.buyAbs]);
      den.set(row, v[MEM.sellAbs] + v[MEM.buyAbs] + 1e-9);
    }
  }
  const ratio = spatialRatio(num, den, 1, rowsInView);
  for (const row of rowsInView) {
    const v = mem.get(row);
    const net = ratio.get(row);
    if (net == null) continue;
    let mass;
    if (run.mode === 'MEMORY') mass = v ? 1 - Math.exp(-v[MEM.visits] / 3) : 0.15;
    else {
      // Spatially smoothed absorption mass.
      let m = 0;
      for (let q = row - 2; q <= row + 2; q++) {
        const w = mem.get(q);
        if (w) m += Math.exp(-((row - q) ** 2) / 2) * (w[MEM.buyAbs] + w[MEM.sellAbs]);
      }
      mass = 1 - Math.exp(-m / 0.6);
    }
    if (mass < 0.04) continue;
    const price = row * bucket;
    const tip = v
      ? `STERM memory @ ${fmtPriceAxis(price)} (at close of this candle)\n` +
        `buy ${v[MEM.buy].toFixed(2)} · sell ${v[MEM.sell].toFixed(2)} · visits ${v[MEM.visits].toFixed(2)}\n` +
        `buy-abs ${v[MEM.buyAbs].toFixed(2)} (resistance) · sell-abs ${v[MEM.sellAbs].toFixed(2)} (support)\n` +
        `buy-eff ${v[MEM.buyEff].toFixed(2)} · sell-eff ${v[MEM.sellEff].toFixed(2)}\n` +
        `accept ${v[MEM.accept].toFixed(2)} · reject ${v[MEM.reject].toFixed(2)}`
      : `STERM @ ${fmtPriceAxis(price)}: no own memory, blended from neighbours`;
    out.set(row, { v: net, a: mass, tip });
  }
  return out;
}

function drawStermColumn(ctx, view, run, idx, g) {
  const { cellX, cellW, cx, barWidth, rh, bucket, yForPrice, globalLow, globalHigh, topPad, chartH } = g;
  const rowLo = Math.ceil(globalLow / bucket);
  const rowHi = Math.floor(globalHigh / bucket);
  const rowsInView = [];
  for (let r = rowLo; r <= rowHi; r++) rowsInView.push(r);
  const field = stermField(run, idx, rowsInView, bucket);
  const pal = STERM_COLORS[run.mode];

  ctx.save();
  ctx.fillStyle = 'rgba(13, 17, 23, 0.5)';
  ctx.fillRect(cellX, topPad, cellW, chartH);
  for (const [row, f] of field) {
    const y = yForPrice(row * bucket);
    if (y < topPad || y > topPad + chartH) continue;
    const c = f.v >= 0 ? pal.pos : pal.neg;
    const alpha = Math.min(0.8, f.a * (0.25 + 0.6 * Math.abs(f.v)));
    ctx.fillStyle = `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${alpha.toFixed(3)})`;
    ctx.fillRect(cellX + 1, y - rh / 2, cellW - 2, Math.max(1, rh));
    view.stermHits.push({ x0: cellX, x1: cellX + cellW, y0: y - rh / 2, y1: y + rh / 2, tip: f.tip });
  }

  // §8 trend + §9 next-state forecast, pinned to the column bottom.
  const r = run.rows[idx];
  const fc = run.forecasts[idx];
  const t = r?.trend;
  const yT = topPad + chartH - 26;
  const yF = topPad + chartH - 11;
  ctx.fillStyle = 'rgba(13, 17, 23, 0.85)';
  ctx.fillRect(cellX, yT - 9, cellW, 30);
  ctx.font = '700 10px JetBrains Mono, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const tone = { bull: '#86efac', bear: '#fca5a5', warn: '#fbbf24', neutral: '#94a3b8' };
  ctx.fillStyle = t ? tone[t.tone] : '#64748b';
  ctx.fillText(t ? t.label : 'trend —', cx, yT, barWidth - 4);
  ctx.font = '600 9px JetBrains Mono, monospace';
  ctx.fillStyle = fc?.top ? '#c4b5fd' : '#64748b';
  ctx.fillText(fc?.top ? `→ ${fc.top.state} ${Math.round(fc.top.p * 100)}%` : '→ —', cx, yF, barWidth - 4);

  const tTip = t
    ? `§8 last ${t.n} candles (${t.dir > 0 ? 'buyers' : t.dir < 0 ? 'sellers' : 'no side'} lead effort, mean E ${stermFmt(t.meanEffort)})\n` +
      `effort slope ${stermFmt(t.effortSlope, 3)}/bar · accel ${stermFmt(t.effortAccel, 3)}\n` +
      `response slope ${stermFmt(t.responseSlope, 3)} ATR/bar · accel ${stermFmt(t.responseAccel, 3)}\n` +
      `effectiveness slope ${stermFmt(t.effSlope, 3)} · surprise slope ${stermFmt(t.surpriseSlope, 3)}\n` +
      `buy-abs bars ${t.buyAbsBars} · sell-abs bars ${t.sellAbsBars}${t.divergence ? '\nDIV: more effort, less response' : ''}`
    : '§8 trend: not enough candles with ATR yet';
  const top3 = (fc?.dist ?? []).slice(0, 4).map((d) => `  ${d.state} ${Math.round(d.p * 100)}%`).join('\n');
  const fTip = fc?.top
    ? `§9 after "${fc.state}" (seen ${fc.n}×), next candle state:\n${top3}\n` +
      `base rate: ${fc.base?.state ?? '—'} ${fc.base ? Math.round(fc.base.p * 100) : '—'}%\n` +
      `track record on this chart: top-1 hit ${fc.hitRate != null ? Math.round(fc.hitRate * 100) : '—'}% ` +
      `vs base ${fc.baseHitRate != null ? Math.round(fc.baseHitRate * 100) : '—'}% (n=${fc.scored})`
    : `§9: "${fc?.state ?? '—'}" seen too few times to forecast`;
  view.stermHits.unshift(
    { x0: cellX, x1: cellX + cellW, y0: yT - 9, y1: yT + 7, tip: tTip },
    { x0: cellX, x1: cellX + cellW, y0: yF - 7, y1: yF + 7, tip: fTip },
  );
  ctx.restore();
}

/* ─────────── Effort–response disagreement (descriptive; not a signal) ─────────── */

const DIS_RGB = { BD: [251, 146, 60], SD: [34, 211, 238] }; // orange = buying, cyan = selling
const DIS_LABEL = {
  BUY_AGREEMENT: 'BUY AGREEMENT',
  BUY_DISAGREEMENT: 'BUY DISAGREEMENT',
  SELL_AGREEMENT: 'SELL AGREEMENT',
  SELL_DISAGREEMENT: 'SELL DISAGREEMENT',
  UNRESOLVED: 'UNRESOLVED',
  BALANCED: 'BALANCED',
};
const DIS_GLOBAL_LABEL = {
  GLOBAL_BUY_DISAGREEMENT: 'G BUY DIS',
  GLOBAL_SELL_DISAGREEMENT: 'G SELL DIS',
  GLOBAL_AGREEMENT: 'G AGREE',
  NEUTRAL: 'G NEUTRAL',
};

function disRgba(rgb, a) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a.toFixed(3)})`;
}

function disPct(v) {
  return v == null || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`;
}

function disSigned(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
}

function disVol(v) {
  return `${v < 0 ? '−' : v > 0 ? '+' : ''}${fmtVolShort(Math.abs(v))}`;
}

/** Tracker per chart; completed candles are frozen inside it. */
function runDisagreement(symbol, bars, nowBucket, livePx) {
  if (fpDisMode === 'OFF' || !bars.length) return null;
  const config = disConfig();
  const key = `${symbol}|${chartTfMinutes}|${selectedExchange}|${footprintMarket()}|${fpDisMode}|${JSON.stringify(config)}`;
  let tracker = disTrackers.get(key);
  if (!tracker) {
    for (const k of disTrackers.keys()) if (k.startsWith(`${symbol}|`)) disTrackers.delete(k);
    tracker = new DisagreementTracker(config);
    disTrackers.set(key, tracker);
  }
  // Liveness from the clock, not from the pan position, so a forming candle is never frozen.
  const lastIsLive = bars[bars.length - 1]?.time === nowBucket;
  const rows = tracker.update(bars, { lastIsLive, liveClose: lastIsLive && livePx ? livePx : null });
  return { config, byTime: new Map(rows.map((r) => [r.time, r])) };
}

function disBoxTip(b, provisional) {
  const posText = b.position === 'ABOVE' ? 'closed ABOVE the box' : b.position === 'BELOW' ? 'closed BELOW the box' : 'closed INSIDE the box';
  const ok = (v) => (v ? '✓' : '✗');
  const isDis = b.classification === 'BUY_DISAGREEMENT' || b.classification === 'SELL_DISAGREEMENT';
  return `${DIS_LABEL[b.classification]}${provisional ? ' · PROVISIONAL (candle still forming)' : ''}\n` +
    `box ${fmtPriceAxis(b.low)} – ${fmtPriceAxis(b.high)}\n` +
    `bid ${fmtVolShort(b.bid)} · ask ${fmtVolShort(b.ask)} · Δ ${disVol(b.delta)}\n` +
    `effort E ${disSigned(b.effort)}\n` +
    `${posText} · R ${disSigned(b.responseTicks, 1)} ticks (tick ${fmtPriceAxis(b.tick)})\n` +
    `strength ${b.strength.toFixed(4)} = |E| ${b.imbalanceStrength.toFixed(2)} × vol ${(b.volumeWeight * 100).toFixed(1)}% × dist ${b.distanceWeight.toFixed(2)}\n` +
    `filters: vol ${ok(b.passes.volume)} share ${ok(b.passes.volumeShare)} imbalance ${ok(b.passes.imbalance)} response ${ok(b.passes.response)}` +
    `${b.marker ? ` → ${b.marker}` : isDis ? ' → below marker threshold' : ''}\n` +
    'Executed aggressive volume vs the close. Not absorption, trapped traders or a direction call.';
}

/** Every box's raw class, the same one its hover names first. */
const DIS_CLASS_TAG = {
  BUY_AGREEMENT: { full: 'BUY AGREE', short: 'BA', color: '#86efac' },
  SELL_AGREEMENT: { full: 'SELL AGREE', short: 'SA', color: '#fca5a5' },
  BUY_DISAGREEMENT: { full: 'BUY DISAGREE', short: 'BD', color: 'rgb(251, 146, 60)' },
  SELL_DISAGREEMENT: { full: 'SELL DISAGREE', short: 'SD', color: 'rgb(34, 211, 238)' },
  UNRESOLVED: { full: 'UNRESOLVED', short: 'UN', color: '#cbd5e1' },
  BALANCED: { full: 'BALANCED', short: 'BAL', color: '#94a3b8' },
};

/**
 * Class tag along the top of a footprint row box, above the bid / ask numbers
 * (which sit on the row's centre line). Full words when they fit, else the code.
 * Rows too short to hold a tag above the numbers get none; hover still names it.
 */
function drawDisagreementClassTag(ctx, b, { cellX, cellW, y, rh, provisional }) {
  const tag = DIS_CLASS_TAG[b.classification];
  if (!tag) return;
  const numFs = Math.min(12, Math.max(9, Math.floor(rh * 0.72)));
  // Room between the row's top edge and the top of the centred numbers.
  const room = rh / 2 - numFs / 2 - 2;
  const fs = room >= 16 ? 11 : room >= 12 ? 9 : 0;
  if (!fs) return;
  const padX = 4;
  const h = fs + 4;
  ctx.save();
  ctx.font = `800 ${fs}px JetBrains Mono, monospace`;
  const maxW = cellW - 4;
  const text = ctx.measureText(tag.full).width + padX * 2 <= maxW ? tag.full : tag.short;
  const w = Math.min(maxW, ctx.measureText(text).width + padX * 2);
  const cx = cellX + cellW / 2;
  const top = y - rh / 2 + 2;
  ctx.globalAlpha = provisional ? 0.7 : 1;
  ctx.fillStyle = tag.color;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(cx - w / 2, top, w, h, 3);
  else ctx.rect(cx - w / 2, top, w, h);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.6)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = '#0b0f14';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, top + h / 2 + 0.5, w - padX);
  ctx.restore();
}

/**
 * BD on the outer edge of the ask half, SD on the outer edge of the bid half.
 * Bid/ask numbers hug the centre line, so the edges stay clear of them.
 */
function drawDisagreementMarkers(ctx, view, boxes, g) {
  const { cellX, cellW, half, rh, yForPrice, topPad, chartH, provisional } = g;
  ctx.save();
  for (const b of boxes) {
    const y = yForPrice(b.price);
    if (y < topPad || y > topPad + chartH) continue;
    view.disHits.push({ x0: cellX, x1: cellX + cellW, y0: y - rh / 2, y1: y + rh / 2, tip: disBoxTip(b, provisional) });
    drawDisagreementClassTag(ctx, b, { cellX, cellW, y, rh, provisional });
    if (!b.marker) continue;
    const rgb = DIS_RGB[b.marker];
    const alpha = (0.35 + 0.65 * b.intensity) * (provisional ? 0.75 : 1);
    const onAsk = b.marker === 'BD';
    const boxX = onAsk ? cellX + half + 1 : cellX + 1;
    const boxW = onAsk ? cellW - half - 2 : half - 2;
    const stripeW = 3;
    const stripeX = onAsk ? boxX + boxW - stripeW : boxX;
    const top = y - rh / 2 + 0.5;
    const h = Math.max(1, rh - 1);
    if (provisional) {
      ctx.strokeStyle = disRgba(rgb, alpha);
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.strokeRect(stripeX + 0.5, top + 0.5, stripeW - 1, Math.max(1, h - 1));
      ctx.setLineDash([]);
    } else {
      ctx.fillStyle = disRgba(rgb, alpha);
      ctx.fillRect(stripeX, top, stripeW, h);
    }

    // Tag only where it fits beside the volume number (same font as drawFpCellText).
    if (rh < 9) continue;
    const fs = Math.min(12, Math.max(9, Math.floor(rh * 0.72)));
    ctx.font = `700 ${fs}px JetBrains Mono, monospace`;
    const numW = Math.min(boxW - 6, ctx.measureText(fmtVolShort(onAsk ? b.ask : b.bid)).width);
    const tagFs = Math.min(9, Math.max(7, Math.floor(rh * 0.6)));
    ctx.font = `800 ${tagFs}px JetBrains Mono, monospace`;
    const tagW = ctx.measureText(b.marker).width;
    const free = boxW - 3 - numW - stripeW - 2;
    if (free < tagW + 2) continue;
    ctx.textBaseline = 'middle';
    ctx.textAlign = onAsk ? 'right' : 'left';
    const tx = onAsk ? stripeX - 1.5 : stripeX + stripeW + 1.5;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(b.marker, tx, y + 0.5);
    ctx.fillStyle = disRgba(rgb, Math.min(1, alpha + 0.15));
    ctx.fillText(b.marker, tx, y + 0.5);
  }
  ctx.restore();
}

function disWindowLine(n, w) {
  if (!w) return `  ${n}: not enough completed candles`;
  const tr = (t) => (t === 'INCREASING' ? '↑' : t === 'DECREASING' ? '↓' : t === 'FLAT' ? '→' : '—');
  const mig = (v) => (v == null ? '—' : `${disSigned(v, 1)}t/bar`);
  const zones = w.repeatedZones.slice(0, 2)
    .map((z) => `${z.side === 'BUY' ? 'BD' : 'SD'} ${fmtPriceAxis(z.low)}–${fmtPriceAxis(z.high)} ×${z.count}`)
    .join(', ');
  return `  ${n}: BD ${tr(w.buyTrend)} SD ${tr(w.sellTrend)} · ΔDB ${disSigned(w.balanceChange)} · flips ${w.polarityTransitions}` +
    ` · migr BD ${mig(w.buyMigrationTicks)} SD ${mig(w.sellMigrationTicks)}${zones ? `\n     repeated: ${zones}` : ''}`;
}

function disCandleTip(c) {
  const s = c.sequence;
  const seq = s
    ? `polarity ${s.polarity}${s.polarityTransition ? ` (flipped from ${s.previousPolarity})` : ''} · streak BD ${s.buyStreak} SD ${s.sellStreak} any ${s.anyStreak}\n` +
      Object.entries(s.windows).map(([n, w]) => disWindowLine(n, w)).join('\n')
    : 'sequence: provisional candle, completed candles only';
  return `Effort–response disagreement${c.provisional ? ' · PROVISIONAL (updates until close)' : ' · frozen at close'}\n` +
    `BD ${disPct(c.buyDisagreementRatio)} (${fmtVolShort(c.buyDisagreement)}) · SD ${disPct(c.sellDisagreementRatio)} (${fmtVolShort(c.sellDisagreement)}) of |Δ| ${fmtVolShort(c.totalDirectionalEffort)}\n` +
    `agree buy ${fmtVolShort(c.buyAgreement)} · sell ${fmtVolShort(c.sellAgreement)} · unresolved ${fmtVolShort(c.unresolvedEffort)}\n` +
    `DB ${disSigned(c.disagreementBalance)} (+ = more selling disagreement) · total ${disPct(c.totalDisagreementRatio)}\n` +
    `strength buy ${c.buyStrength.toFixed(3)} · sell ${c.sellStrength.toFixed(3)} · significant BD ${c.significantBuyDisagreements} SD ${c.significantSellDisagreements}\n` +
    `global: candle Δ ${disVol(c.candleDelta)} vs close−open ${disSigned(c.priceResponse, 4)} → ${c.global.replace(/_/g, ' ')}\n` +
    `${seq}\n` +
    'Descriptive only: not absorption, trapped traders or a direction call.';
}

function drawDisagreementSummary(ctx, c, cx, y0, maxW) {
  if (!c) return null;
  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = c.provisional ? 0.65 : 0.95;
  const left = `BD ${disPct(c.buyDisagreementRatio)}`;
  const right = `SD ${disPct(c.sellDisagreementRatio)}`;
  ctx.font = '700 11px JetBrains Mono, monospace';
  const gap = 8;
  const lw = ctx.measureText(left).width;
  const rw = ctx.measureText(right).width;
  const total = Math.min(maxW, lw + gap + rw);
  const x0 = cx - total / 2;
  const y1 = y0 + 8;
  ctx.textAlign = 'left';
  ctx.fillStyle = disRgba(DIS_RGB.BD, 1);
  ctx.fillText(left, x0, y1, maxW / 2);
  ctx.textAlign = 'right';
  ctx.fillStyle = disRgba(DIS_RGB.SD, 1);
  ctx.fillText(right, x0 + total, y1, maxW / 2);

  const db = c.disagreementBalance;
  ctx.textAlign = 'center';
  ctx.font = '700 11px JetBrains Mono, monospace';
  ctx.fillStyle = db == null || Math.abs(db) < 0.005 ? '#94a3b8' : db > 0 ? disRgba(DIS_RGB.SD, 1) : disRgba(DIS_RGB.BD, 1);
  ctx.fillText(`DB ${disSigned(db)}${c.provisional ? ' ~' : ''}`, cx, y1 + 14, maxW);

  ctx.font = '600 9px JetBrains Mono, monospace';
  ctx.fillStyle = c.global === 'GLOBAL_BUY_DISAGREEMENT' ? disRgba(DIS_RGB.BD, 1)
    : c.global === 'GLOBAL_SELL_DISAGREEMENT' ? disRgba(DIS_RGB.SD, 1)
      : '#94a3b8';
  const g = DIS_GLOBAL_LABEL[c.global] + (c.global === 'GLOBAL_AGREEMENT' ? (c.globalSide === 'BUY' ? ' ▲' : ' ▼') : '');
  ctx.fillText(c.provisional ? `${g} · LIVE` : g, cx, y1 + 27, maxW);
  ctx.restore();
  return { x0: cx - maxW / 2, x1: cx + maxW / 2, y0: y0, y1: y1 + 33, tip: disCandleTip(c) };
}

/* ─────────── Market context labels (descriptive; not a signal) ─────────── */

function runMarketContext(symbol, bars, nowBucket, livePx) {
  if (fpCtxMode !== 'ON' || !bars.length) return null;
  const config = ctxConfig();
  const key = `${symbol}|${chartTfMinutes}|${selectedExchange}|${footprintMarket()}|${JSON.stringify(config)}`;
  let tracker = ctxTrackers.get(key);
  if (!tracker) {
    for (const k of ctxTrackers.keys()) if (k.startsWith(`${symbol}|`)) ctxTrackers.delete(k);
    tracker = new MarketContextTracker(config);
    ctxTrackers.set(key, tracker);
  }
  const lastIsLive = bars[bars.length - 1]?.time === nowBucket;
  const rows = tracker.update(bars, { lastIsLive, liveClose: lastIsLive && livePx ? livePx : null });
  return { config, byTime: new Map(rows.map((r) => [r.time, r])) };
}

const CTX_STATE_SHORT = {
  STRENGTHENING: 'STR ↑',
  PERSISTENT: 'PERS',
  EMERGING: 'EMRG',
  WEAKENING: 'WEAK',
  REVERSING: 'REV',
  CONFLICTING: 'CONFL',
  ISOLATED: 'ISO',
  INSUFFICIENT_DATA: 'N/A',
  NONE: '—',
};
const CTX_STATE_COLOR = {
  STRENGTHENING: '#86efac',
  PERSISTENT: '#a7f3d0',
  EMERGING: '#fde68a',
  WEAKENING: '#fdba74',
  REVERSING: '#fca5a5',
  CONFLICTING: '#c4b5fd',
  ISOLATED: '#cbd5e1',
};

function ctxNum(v, d = 2) {
  return disSigned(v, d);
}

function ctxPx(v) {
  return v == null || !Number.isFinite(v) ? '—' : fmtPriceAxis(v);
}

function ctxRef(t) {
  if (!t) return '  none (no move above the minimum displacement yet)';
  const dir = t.direction > 0 ? 'bullish' : 'bearish';
  return `  ${dir} ${ctxPx(t.origin)} → ${ctxPx(t.destination)} (ref ${fmtFpCandleLabel(t.refTime, chartTfMinutes)}, ${t.barsSince} bar${t.barsSince === 1 ? '' : 's'} ago)\n` +
    `  retained ${disPct(t.retention)} · lost ${disPct(t.retracement)} · change ${t.retentionChange == null ? '—' : disPct(t.retentionChange)}\n` +
    `  opposing ${fmtVolShort(t.opposingEffort)} (${t.opposingLevel ?? '—'}${t.opposingPct == null ? '' : `, p${Math.round(t.opposingPct)}`}) · cum ${fmtVolShort(t.cumOpposing)} vs supporting ${fmtVolShort(t.cumSupporting)}\n` +
    `  lowest retention ${disPct(t.minRetention)}${t.originErased ? ' · ORIGIN ERASED' : ''} · failed erase attempts ${t.failedEraseAttempts}`;
}

function ctxTip(r, cfg) {
  const p = contextPanel(r, cfg);
  const s = r.spatial;
  const d = s.distribution;
  const dom = (label, b) => (b ? `${label} ${ctxPx(b.price)} (close ${b.close}${b.tieCount > 1 ? `, tie ×${b.tieCount}` : ''})` : `${label} —`);
  const lines = [
    `Market context${r.provisional ? ' · PROVISIONAL (updates until close)' : ' · frozen at close'}`,
    `VOLUME MIGRATION: ${p.volumeMigration ?? '—'}`,
    `TERRITORY RETAINED: ${disPct(p.territoryRetained)}${p.territoryMethod ? ` (${p.territoryMethod === 'EXPANSION' ? 'last expansion' : 'previous candle'})` : ''}`,
    `OPPOSING EFFORT: ${p.opposingEffort ?? '—'}`,
    `DISAGREEMENT: ${p.disagreement ?? '—'}`,
    `PERSISTENCE: ${p.persistence ? `${p.persistence.matching} / ${p.persistence.valid}` : '—'}`,
    `CONTEXT: ${p.context ?? 'provisional'}${p.pattern ? ` · ${p.pattern}` : ''}`,
    '',
    `Spatial (ATR ${ctxPx(r.atr)})`,
    `  centres: vol ${ctxPx(s.volumeCenter)} · buy ${ctxPx(s.buyCenter)} · sell ${ctxPx(s.sellCenter)} · |Δ| ${ctxPx(s.effortCenter)}`,
    `  close vs vol ${ctxNum(s.closeVsVolumeCenter)} · buy ${ctxNum(s.closeVsBuyCenter)} · sell ${ctxNum(s.closeVsSellCenter)} · |Δ| ${ctxNum(s.closeVsEffortCenter)} ATR`,
    `  buy − sell centre ${ctxNum(s.buySellSeparation)} ATR`,
    `  buys above close ${disPct(d.buyAbovePct)} · inside ${disPct(d.buyInsidePct)} · below ${disPct(d.buyBelowPct)}`,
    `  sells above close ${disPct(d.sellAbovePct)} · inside ${disPct(d.sellInsidePct)} · below ${disPct(d.sellBelowPct)}`,
    `  migration ATR: vol ${ctxNum(s.volumeMigrationAtr)} · buy ${ctxNum(s.buyMigrationAtr)} · sell ${ctxNum(s.sellMigrationAtr)} · |Δ| ${ctxNum(s.effortMigrationAtr)}`,
    `  ${dom('POC', s.dominant.poc)} · ${dom('max |Δ|', s.dominant.maxAbsDelta)}`,
    `  ${dom('max buy', s.dominant.maxBuy)} · ${dom('max sell', s.dominant.maxSell)}`,
    `  ${dom('top BD', s.dominant.strongestBuyDisagreement)} · ${dom('top SD', s.dominant.strongestSellDisagreement)}`,
    'Territory · last expansion',
    ctxRef(r.territory.expansion),
    'Territory · previous candle',
    ctxRef(r.territory.previous),
    `Structure: Δclose ${ctxNum(r.structure.structuralResponseAtr)} ATR · body ${ctxNum(r.structure.internalResponseAtr)} ATR` +
      `${r.structure.acceptedAbove ? ' · closed above prev high' : r.structure.acceptedBelow ? ' · closed below prev low' : ''}` +
      `${r.structure.failedBreakUp ? ' · wick-only break up' : ''}${r.structure.failedBreakDown ? ' · wick-only break down' : ''}`,
  ];
  const seq = r.sequence;
  if (seq?.headline) {
    const pat = seq.patterns[seq.headline.id];
    lines.push('', `Pattern ${seq.headline.id} · ${pat.name} · ${pat.transition} · windows full ${pat.windowAgreement.full}/${pat.windowAgreement.evaluated}`);
    for (const [n, w] of Object.entries(pat.windows)) {
      const marks = w.conditions.map((c) => `${c.status === 'MATCH' ? '✓' : c.status === 'CONTRA' ? '✗' : c.status === 'NA' ? '·' : '~'} ${c.text}`).join(' | ');
      lines.push(`  ${n}: ${w.state} · ${w.matchingCandles}/${w.validCandles} candles · run ${w.run}${marks ? `\n     ${marks}` : ''}`);
    }
  }
  lines.push('Descriptive only: not a prediction or a trade signal.');
  return lines.join('\n');
}

function drawContextLabels(ctx, r, cfg, cx, y0, maxW) {
  if (!r) return null;
  const p = contextPanel(r, cfg);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = r.provisional ? 0.65 : 0.95;
  ctx.font = '700 11px JetBrains Mono, monospace';

  const vs = r.spatial.closeVsVolumeCenter;
  const arrow = p.volumeMigration === 'UP' ? '▲' : p.volumeMigration === 'DOWN' ? '▼' : p.volumeMigration === 'STABLE' ? '=' : '';
  ctx.fillStyle = vs == null ? '#94a3b8' : vs > 0 ? '#86efac' : vs < 0 ? '#fca5a5' : '#cbd5e1';
  ctx.fillText(`VC${arrow} ${ctxNum(vs, 1)}`, cx, y0 + 7, maxW);

  const ref = r.territory.expansion ?? r.territory.previous;
  const ret = ref?.retention;
  ctx.fillStyle = ret == null ? '#94a3b8' : ret >= 1 ? '#86efac' : ret >= 0.5 ? '#d0d7e2' : ret >= 0 ? '#fdba74' : '#fca5a5';
  const opp = p.opposingEffort ? ` ${p.opposingEffort[0]}` : '';
  const dir = ref ? (ref.direction > 0 ? '▲' : '▼') : '';
  ctx.fillText(ref ? `${dir}RET ${disPct(ret)}${opp}` : 'RET —', cx, y0 + 21, maxW);

  ctx.font = '700 10px JetBrains Mono, monospace';
  if (r.provisional) {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('CTX LIVE', cx, y0 + 35, maxW);
  } else {
    const head = r.sequence?.headline;
    if (r.sequence?.context === 'CONFLICTING') {
      ctx.fillStyle = CTX_STATE_COLOR.CONFLICTING;
      ctx.fillText('BULL × BEAR CONFL', cx, y0 + 35, maxW);
    } else {
      ctx.fillStyle = head ? (CTX_STATE_COLOR[head.state] ?? '#cbd5e1') : '#64748b';
      ctx.fillText(head ? `${head.short} ${CTX_STATE_SHORT[head.state]}` : 'CTX —', cx, y0 + 35, maxW);
    }
  }
  ctx.restore();
  return { x0: cx - maxW / 2, x1: cx + maxW / 2, y0, y1: y0 + 42, tip: ctxTip(r, cfg) };
}

const DIS_POS_STYLE = {
  BUY: { text: '▲ BUY', fill: '#22c55e' },
  SELL: { text: '▼ SELL', fill: '#ef4444' },
  WAIT: { text: '● WAIT', fill: '#64748b' },
};

/**
 * Position badge above the last completed candle, from its disagreement and
 * unresolved effort (disagreementPosition). A reading, not an order.
 */
function drawDisagreementPositionBadge(ctx, c, cx, topPad, xMin, xMax) {
  const r = disagreementPosition(c);
  const st = DIS_POS_STYLE[r.side];
  ctx.save();
  ctx.font = '800 13px JetBrains Mono, monospace';
  const sub = r.edge == null ? '' : ` SD ${disPct(r.sellDisagreement)} · BD ${disPct(r.buyDisagreement)} · UN ${disPct(r.unresolved)}`;
  ctx.font = '700 10px JetBrains Mono, monospace';
  const subW = sub ? ctx.measureText(sub).width : 0;
  ctx.font = '800 13px JetBrains Mono, monospace';
  const mainW = ctx.measureText(st.text).width;
  const w = mainW + (sub ? subW + 10 : 0) + 14;
  const h = 20;
  const x0 = Math.max(xMin, Math.min(xMax - w, cx - w / 2));
  const y0 = topPad - h - 10;
  ctx.fillStyle = st.fill;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x0, y0, w, h, 4);
  else ctx.rect(x0, y0, w, h);
  ctx.fill();
  // Pointer down to the candle.
  ctx.beginPath();
  ctx.moveTo(cx - 5, y0 + h);
  ctx.lineTo(cx + 5, y0 + h);
  ctx.lineTo(cx, y0 + h + 6);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(st.text, x0 + 7, y0 + h / 2 + 0.5);
  if (sub) {
    ctx.font = '700 10px JetBrains Mono, monospace';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
    ctx.fillText(sub, x0 + 7 + mainW + 10, y0 + h / 2 + 0.5);
  }
  ctx.restore();
  const cfg = DISAGREEMENT_POSITION_DEFAULTS;
  const tip = [
    `Position reading · last completed candle ${fmtFpCandleLabel(c.time, chartTfMinutes)}: ${r.side}`,
    `Why: ${r.reason}`,
    '',
    `SD ${disPct(r.sellDisagreement)}  sell-delta boxes the close finished above (sellers failed → BUY lean)`,
    `BD ${disPct(r.buyDisagreement)}  buy-delta boxes the close finished below (buyers failed → SELL lean)`,
    `UN ${disPct(r.unresolved)}  delta boxes the close finished inside (undecided)`,
    `edge SD − BD ${r.edge == null ? '—' : disSigned(r.edge)}`,
    '',
    'Computed from the boxes drawn on this candle, the same ones the row labels and hover name.',
    `Rule: UN ≥ ${Math.round(cfg.maxUnresolved * 100)}% → WAIT · edge ≥ +${Math.round(cfg.minEdge * 100)}% → BUY · edge ≤ −${Math.round(cfg.minEdge * 100)}% → SELL · else WAIT`,
    'A deterministic reading of the footprint, not a forecast or a trade instruction.',
  ].join('\n');
  return { x0, x1: x0 + w, y0, y1: y0 + h + 6, tip };
}

/* ─────────── Agreement migration layers (descriptive; not a signal) ─────────── */

function agreeLayersOn() {
  return AGREE_LAYER_IDS.some((id) => fpAgreeLayers[id]);
}

function agreeBarLevels(bar, bucket, completed) {
  if (!completed) return bucketBarLevels(bar, bucket);
  let byBucket = agreeLevelCache.get(bar);
  if (!byBucket) {
    byBucket = new Map();
    agreeLevelCache.set(bar, byBucket);
  }
  let lv = byBucket.get(bucket);
  if (!lv) {
    lv = bucketBarLevels(bar, bucket).sort((a, b) => a.price - b.price);
    byBucket.set(bucket, lv);
  }
  return lv;
}

/**
 * Tracker per chart on the boxes drawn on screen (display bucket), so every
 * state, centre and transition refers to a box the user can hover.
 */
function runAgreement(symbol, bars, nowBucket, livePx, bucket) {
  if (!agreeLayersOn() || !bars.length) return null;
  const tick = tickSize(bars[bars.length - 1].close);
  const config = agreeConfig(bucket, tick);
  const key = `${symbol}|${chartTfMinutes}|${selectedExchange}|${footprintMarket()}|${bucket}|${JSON.stringify(config)}`;
  let tracker = agreeTrackers.get(key);
  if (!tracker) {
    for (const k of agreeTrackers.keys()) if (k.startsWith(`${symbol}|`)) agreeTrackers.delete(k);
    tracker = new AgreementTracker(config);
    agreeTrackers.set(key, tracker);
  }
  const lastIsLive = bars[bars.length - 1]?.time === nowBucket;
  const input = bars.map((b, i) => ({
    time: b.time,
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    levels: agreeBarLevels(b, bucket, !(lastIsLive && i === bars.length - 1)),
  }));
  const rows = tracker.update(input, { lastIsLive, liveClose: lastIsLive && livePx ? livePx : null });
  // Unresolved boxes → how (and when) they ended. Keyed by origin candle and box.
  const endings = new Map();
  for (const r of rows) for (const e of r.resolutions) endings.set(`${e.originTime}|${e.low}|${e.high}`, e);
  return { config, rows, byTime: new Map(rows.map((r) => [r.time, r])), endings };
}

const AGREE_COLOR = {
  BA: '#22c55e',
  SA: '#ef4444',
  BD: 'rgb(251, 146, 60)',
  SD: 'rgb(34, 211, 238)',
  UN: 'rgba(148, 163, 184, 0.9)',
};
const AGREE_TRANSITION_COLOR = { 'SD→BA': '#86efac', 'BD→SA': '#fca5a5', 'BA→BD': 'rgb(253, 186, 116)', 'SA→SD': 'rgb(103, 232, 249)' };
const AGREE_RESOLUTION = {
  DELAYED_BA: { text: '→BA', color: '#86efac', name: 'delayed BUY AGREEMENT (closed above)' },
  DELAYED_BD: { text: '→BD', color: 'rgb(253, 186, 116)', name: 'delayed BUY DISAGREEMENT (closed below)' },
  DELAYED_SA: { text: '→SA', color: '#fca5a5', name: 'delayed SELL AGREEMENT (closed below)' },
  DELAYED_SD: { text: '→SD', color: 'rgb(103, 232, 249)', name: 'delayed SELL DISAGREEMENT (closed above)' },
  EXPIRED: { text: '✕', color: '#94a3b8', name: 'expired (close stayed inside)' },
};

function agreeMig(m) {
  if (!m) return '—';
  if (m.raw == null) return m.kind;
  const sign = m.raw > 0 ? '+' : m.raw < 0 ? '−' : '';
  return `${m.kind} ${sign}${Math.abs(m.ticks).toFixed(1)} ticks${m.atr == null ? '' : ` (${disSigned(m.atr, 2)} ATR)`}${m.directionChange ? ' · DIRECTION CHANGE' : ''}`;
}

function agreeCentreTip(r, st, cfg) {
  const w = r.windows?.[cfg.primaryWindow];
  return [
    `${st} centre ${fmtPriceAxis(r.centers[st])} · ${fmtFpCandleLabel(r.time, chartTfMinutes)}${r.provisional ? ' · PROVISIONAL' : ''}`,
    `strength ${fmtVolShort(r.strength[st])} · ratio ${disPct(r.ratio[st])} of Σ|Δ| ${fmtVolShort(r.totalEffort)}`,
    `migration ${agreeMig(r.migration[st])}`,
    w ? `${cfg.primaryWindow}-candle: ${w.direction[st] ?? '—'} · velocity ${w.velocity[st] == null ? '—' : w.velocity[st].toFixed(2)} ticks/candle · persistence ${disPct(w.persistence[st])}` : `${cfg.primaryWindow}-candle window: not enough completed candles`,
    'Centre = |Δ|-weighted mean price of this candle\'s boxes in that state. Missing state → no point.',
  ].join('\n');
}

/**
 * Paints layers A–D over the footprint and E in the top-left corner.
 * `cols` carries each visible candle's geometry and its agreement row.
 */
function drawAgreementLayers(ctx, view, run, cols, g) {
  const { yForPrice, rh, topPad, chartH, leftPad, plotRight } = g;
  const L = fpAgreeLayers;
  const inPlot = (y) => y >= topPad && y <= topPad + chartH;
  ctx.save();

  // C · unresolved zones, under everything else.
  if (L.C) {
    const byTime = new Map(cols.map((c, i) => [c.r?.time, i]));
    const first = cols[0]?.r?.time ?? Infinity;
    ctx.font = '800 9px JetBrains Mono, monospace';
    for (const row of run.rows) {
      if (row.provisional) continue;
      // Origins up to one expiry window before the view can still reach into it.
      for (const p of row.pending) {
        if (p.originTime !== row.time) continue;
        const end = run.endings.get(`${p.originTime}|${p.low}|${p.high}`) ?? null;
        const endTime = end?.resolvedTime ?? cols[cols.length - 1]?.r?.time;
        if (endTime == null || endTime < first) continue;
        const i0 = byTime.get(p.originTime);
        const i1 = byTime.get(endTime) ?? cols.length - 1;
        if (i0 == null && p.originTime > first) continue;
        const a = cols[i0 ?? 0];
        const b = cols[i1];
        if (!a || !b) continue;
        const x0 = i0 == null ? leftPad : a.cellX;
        const x1 = b.cellX + b.cellW;
        const y0 = yForPrice(p.high);
        const y1 = yForPrice(p.low);
        if (y1 < topPad || y0 > topPad + chartH) continue;
        ctx.fillStyle = p.state === 'UB' ? 'rgba(148, 163, 184, 0.05)' : 'rgba(100, 116, 139, 0.06)';
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0 - 1, y1 - y0 - 1);
        ctx.setLineDash([]);
        const kind = end ? AGREE_RESOLUTION[end.resolution] : null;
        const text = kind ? kind.text : '…';
        const tw = ctx.measureText(text).width + 6;
        // Lower-right corner of the zone: the bid / ask numbers sit on the row's centre line.
        const mx = x1 - tw - 2;
        const my = Math.max(y0 + 7, y1 - 8);
        ctx.fillStyle = 'rgba(11, 15, 20, 0.85)';
        ctx.fillRect(mx, my - 6, tw, 12);
        ctx.fillStyle = kind ? kind.color : '#cbd5e1';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, mx + 3, my + 0.5);
        const tip = [
          `Unresolved ${p.state === 'UB' ? 'BUYING (UB, Δ > 0)' : 'SELLING (US, Δ < 0)'} · box ${fmtPriceAxis(p.low)} – ${fmtPriceAxis(p.high)}`,
          `origin ${fmtFpCandleLabel(p.originTime, chartTfMinutes)} · Δ ${disSigned(p.delta, 0)} · vol ${fmtVolShort(p.volume)}`,
          end
            ? `${kind.name} at ${fmtFpCandleLabel(end.resolvedTime, chartTfMinutes)} after ${end.elapsed} candle${end.elapsed === 1 ? '' : 's'}`
            : 'still pending: no later close has left the box yet',
          `First close outside the box resolves it; expires after ${run.config.unresolvedExpiry} candles. The origin class stays UB / US.`,
        ].join('\n');
        view.microHits.push({ x0: mx, x1: mx + tw, y0: my - 6, y1: my + 6, tip });
      }
    }
  }

  // A · BA / SA centre lines through the candle column; a missing state breaks the line.
  if (L.A) {
    for (const st of ['BA', 'SA']) {
      ctx.strokeStyle = AGREE_COLOR[st];
      ctx.fillStyle = AGREE_COLOR[st];
      ctx.lineWidth = 1.75;
      let prev = null;
      for (const c of cols) {
        const v = c.r?.centers?.[st];
        const present = v != null && (c.r.ratio[st] ?? 0) >= run.config.presenceMin;
        if (!present) {
          prev = null;
          continue;
        }
        const pt = { x: c.wickX, y: yForPrice(v) };
        if (prev && inPlot(pt.y) && inPlot(prev.y)) {
          ctx.globalAlpha = c.r.provisional ? 0.55 : 0.9;
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(pt.x, pt.y);
          ctx.stroke();
        }
        if (inPlot(pt.y)) {
          ctx.globalAlpha = c.r.provisional ? 0.55 : 1;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 3, 0, Math.PI * 2);
          ctx.fill();
          view.microHits.push({ x0: pt.x - 5, x1: pt.x + 5, y0: pt.y - 5, y1: pt.y + 5, tip: agreeCentreTip(c.r, st, run.config) });
        }
        prev = pt;
      }
    }
    ctx.globalAlpha = 1;
  }

  // B · BD (orange, ask edge) and SD (cyan, bid edge) at their centres; size follows the ratio.
  if (L.B) {
    for (const c of cols) {
      if (!c.r) continue;
      for (const st of ['BD', 'SD']) {
        const v = c.r.centers[st];
        const ratio = c.r.ratio[st] ?? 0;
        if (v == null || ratio < run.config.presenceMin) continue;
        const y = yForPrice(v);
        if (!inPlot(y)) continue;
        const sz = 4 + Math.min(1, ratio / 0.5) * 4;
        const x = st === 'BD' ? c.cellX + c.cellW - sz - 2 : c.cellX + sz + 2;
        ctx.globalAlpha = c.r.provisional ? 0.6 : 1;
        ctx.fillStyle = AGREE_COLOR[st];
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y - sz);
        ctx.lineTo(x + sz, y);
        ctx.lineTo(x, y + sz);
        ctx.lineTo(x - sz, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        view.microHits.push({ x0: x - sz, x1: x + sz, y0: y - sz, y1: y + sz, tip: agreeCentreTip(c.r, st, run.config) });
      }
    }
    ctx.globalAlpha = 1;
  }

  // D · transition labels on the row's lower-left corner, clear of the centred bid / ask numbers.
  if (L.D) {
    const fs = rh >= 22 ? 10 : rh >= 14 ? 9 : 8;
    ctx.font = `800 ${fs}px JetBrains Mono, monospace`;
    for (const c of cols) {
      if (!c.r) continue;
      for (const t of c.r.transitions) {
        if (!t.meaningful || !CHART_TRANSITIONS.includes(t.label)) continue;
        const y = yForPrice(t.price);
        if (!inPlot(y)) continue;
        const text = t.label;
        const w = Math.min(c.cellW / 2 - 2, ctx.measureText(text).width + 6);
        const h = fs + 3;
        const x0 = c.cellX + 2;
        const yTop = Math.min(y + rh / 2 - h - 1, y + 2);
        ctx.globalAlpha = c.r.provisional ? 0.65 : 1;
        ctx.fillStyle = AGREE_TRANSITION_COLOR[t.label];
        ctx.fillRect(x0, yTop, w, h);
        ctx.fillStyle = '#0b0f14';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x0 + 3, yTop + h / 2 + 0.5, w - 4);
        const tip = [
          `${t.label} · ${t.prevState} → ${t.state} in the same price zone${c.r.provisional ? ' · PROVISIONAL' : ''}`,
          `zone now ${fmtPriceAxis(t.low)} – ${fmtPriceAxis(t.high)} · before ${fmtPriceAxis(t.prevLow)} – ${fmtPriceAxis(t.prevHigh)} (overlap ${Math.round(t.overlap * 100)}%${t.samePrice ? ', same box' : ''})`,
          `Δ ${disSigned(t.prevDelta, 0)} → ${disSigned(t.delta, 0)} · effort change ${disSigned(t.effortChange, 0)} · close change ${fmtPriceAxis(t.closeChange)}`,
          `held ${t.state} for ${t.consecutive} candle${t.consecutive === 1 ? '' : 's'}`,
          'Matched by price overlap with the previous candle\'s box, not by row number.',
        ].join('\n');
        view.microHits.push({ x0, x1: x0 + w, y0: yTop, y1: yTop + h, tip });
      }
    }
    ctx.globalAlpha = 1;
  }

  // E · context panel for the last completed candle on screen.
  if (L.E) {
    const last = [...cols].reverse().find((c) => c.r && !c.r.provisional)?.r ?? null;
    if (last) {
      const p = agreementPanel(last, run.config);
      const mig = (d) => (d === 'UP' ? '↑ UP' : d === 'DOWN' ? '↓ DOWN' : d === 'FLAT' ? '→ FLAT' : '—');
      const lines = [
        ['BA MIGRATION', mig(p.baMigration), AGREE_COLOR.BA],
        ['SA MIGRATION', mig(p.saMigration), AGREE_COLOR.SA],
        ['AGREEMENT BAL', disSigned(p.agreementBalance), p.agreementBalance > 0 ? AGREE_COLOR.BA : p.agreementBalance < 0 ? AGREE_COLOR.SA : '#cbd5e1'],
        ['DISAGREEMENT BAL', disSigned(p.disagreementBalance), p.disagreementBalance > 0 ? AGREE_COLOR.SD : p.disagreementBalance < 0 ? AGREE_COLOR.BD : '#cbd5e1'],
        ['UNRESOLVED EFFORT', disPct(p.unresolvedEffort), '#cbd5e1'],
        ['PERSISTENCE', p.persistence ? `${p.persistence.matching}/${p.persistence.valid}` : '—', '#cbd5e1'],
        ['MARKET STATE', (p.marketState ?? '—').replace(/_/g, ' '), /BULL/.test(p.marketState ?? '') ? '#86efac' : /BEAR/.test(p.marketState ?? '') ? '#fca5a5' : '#e2e8f0'],
      ];
      ctx.font = '700 10px JetBrains Mono, monospace';
      const labW = Math.max(...lines.map((l) => ctx.measureText(l[0]).width));
      ctx.font = '800 11px JetBrains Mono, monospace';
      const valW = Math.max(...lines.map((l) => ctx.measureText(l[1]).width));
      const w = labW + valW + 22;
      const lh = 14;
      const h = lines.length * lh + 18;
      const x0 = leftPad + 6;
      const y0 = topPad + 6;
      ctx.fillStyle = 'rgba(11, 15, 20, 0.88)';
      ctx.strokeStyle = '#2a3342';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x0, y0, w, h, 5);
      else ctx.rect(x0, y0, w, h);
      ctx.fill();
      ctx.stroke();
      ctx.textBaseline = 'middle';
      ctx.font = '700 9px JetBrains Mono, monospace';
      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'left';
      ctx.fillText(`AGREEMENT · ${fmtFpCandleLabel(last.time, chartTfMinutes)}`, x0 + 8, y0 + 9);
      lines.forEach(([lab, val, col], k) => {
        const y = y0 + 20 + k * lh + lh / 2 - 2;
        ctx.font = '700 10px JetBrains Mono, monospace';
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'left';
        ctx.fillText(lab, x0 + 8, y);
        ctx.font = '800 11px JetBrains Mono, monospace';
        ctx.fillStyle = col;
        ctx.textAlign = 'right';
        ctx.fillText(val, x0 + w - 8, y);
      });
      const m = last.machine;
      const heads = AGREEMENT_PATTERN_IDS.map((id) => {
        const pw = last.patterns?.[id]?.windows?.[run.config.primaryWindow];
        return pw ? `  ${id} ${AGREEMENT_PATTERN_NAMES[id].name}: ${pw.state} (${pw.matching}/${pw.evaluable} conditions, ${pw.matchingCandles}/${pw.validCandles} candles)` : `  ${id}: —`;
      });
      const st = last.unresolvedStats;
      const tip = [
        `Agreement context · last completed candle ${fmtFpCandleLabel(last.time, chartTfMinutes)}`,
        `state ${m?.state ?? '—'}${m?.previous ? ` (was ${m.previous})` : ''} · ${m?.duration ?? 0} candle${m?.duration === 1 ? '' : 's'}`,
        m ? `why: ${m.reason}` : '',
        m?.supporting?.length ? `supporting: ${m.supporting.join(', ')}` : 'supporting: none',
        m?.contradicting?.length ? `contradicting: ${m.contradicting.join(', ')}` : 'contradicting: none',
        '',
        `BA ${disPct(last.ratio.BA)} · SA ${disPct(last.ratio.SA)} · BD ${disPct(last.ratio.BD)} · SD ${disPct(last.ratio.SD)} · UB ${disPct(last.ratio.UB)} · US ${disPct(last.ratio.US)} of Σ|Δ| ${fmtVolShort(last.totalEffort)}`,
        `agreement BA − SA ${disSigned(last.agreementBalance)} · disagreement SD − BD ${disSigned(last.disagreementBalance)} · unresolved UB − US ${disSigned(last.unresolvedBalance)}`,
        `BA ${agreeMig(last.migration.BA)}`,
        `SA ${agreeMig(last.migration.SA)}`,
        '',
        `patterns over ${run.config.primaryWindow} candles:`,
        ...heads,
        '',
        st ? `unresolved: ${st.created} made · ${st.resolved} resolved (BA ${st.delayedBA} / BD ${st.delayedBD} / SA ${st.delayedSA} / SD ${st.delayedSD}) · ${st.expired} expired · ${st.pending} pending · avg ${st.avgResolutionCandles == null ? '—' : st.avgResolutionCandles.toFixed(1)} candles` : '',
        'Deterministic description of completed candles. Not a forecast or a trade instruction.',
      ].filter((x) => x !== '').join('\n');
      view.microHits.push({ x0, x1: x0 + w, y0, y1: y0 + h, tip });
    }
  }
  void plotRight;
  ctx.restore();
}

function drawFootprint(symbol = selectedSymbol) {
  const view = fpViews.get(symbol);
  if (!view?.ctx || !view.canvas) return;
  const liveBtn = document.getElementById('chart-live-btn');
  const bars = footprintBars(symbol);
  if (syncFootPane(view, bars.length > 0)) resizeFpView(symbol);
  const W = view.canvas.width / devicePixelRatio;
  const H = view.canvas.height / devicePixelRatio;
  const ctx = view.ctx;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#0d1117';
  ctx.fillRect(0, 0, W, H);

  if (bars.length === 0) {
    liveBtn?.classList.add('hidden');
    ctx.fillStyle = '#8b949e';
    ctx.font = '12px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Waiting for footprint…', W / 2, H / 2);
    const meta = view.card?.querySelector('[data-fp-meta]');
    if (meta) meta.textContent = 'loading';
    view.priceScale = null;
    drawPriceHover(symbol);
    return;
  }

  const { leftPad, priceAxisWidth, railW, candleW, cellW, barWidth, stride, visibleBars } = fpLayout(W);
  // Just enough room for the passive-book rail header (drawn up to 32px above the plot).
  const topPad = 44;
  const plotBottom = 8;
  const chartH = Math.max(48, H - topPad - plotBottom);
  clampFpPan(view, bars.length, W);
  liveBtn?.classList.toggle('hidden', [...fpViews.values()].every((v) => v.panBars < 0.15));

  const pan = Math.round(view.panBars);
  const endIdx = bars.length - pan;
  const startIdx = Math.max(0, endIdx - visibleBars);
  const visible = bars.slice(startIdx, endIdx);

  if (visible.length === 0) {
    ctx.fillStyle = '#8b949e';
    ctx.font = '12px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No footprint bars yet', W / 2, H / 2);
    view.priceScale = null;
    drawPriceHover(symbol);
    return;
  }

  // Bucket from the full loaded series so panning does not re-merge price levels
  // on the same candle (e.g. 01:30 looking different when you drag left).
  let seriesHigh = -Infinity;
  let seriesLow = Infinity;
  for (const bar of bars) {
    if (bar.high > seriesHigh) seriesHigh = bar.high;
    if (bar.low < seriesLow) seriesLow = bar.low;
  }
  const bucket = displayBucket(seriesHigh, seriesLow, chartH);

  let globalHigh = -Infinity;
  let globalLow = Infinity;
  for (const bar of visible) {
    if (bar.high > globalHigh) globalHigh = bar.high;
    if (bar.low < globalLow) globalLow = bar.low;
  }
  const lastBar = visible[visible.length - 1];
  const livePx = latestLivePrice(symbol, lastBar?.close ?? 0);
  const nowBucket = fpCandleTime(Date.now(), chartTfMinutes);
  const lastIsLive = pan < 0.15 && lastBar?.time === nowBucket;
  if (livePx) {
    globalHigh = Math.max(globalHigh, livePx);
    globalLow = Math.min(globalLow, livePx);
  }
  const book = orderBookFor(symbol);
  if (book && pan < 0.15 && Number.isFinite(globalHigh) && Number.isFinite(globalLow)) {
    const midPx = livePx || (globalHigh + globalLow) / 2;
    const capLo = midPx * 0.7;
    const capHi = midPx * 1.3;
    for (const lvl of book.bids) {
      const p = Number(lvl.price);
      if (p >= capLo && p < globalLow) globalLow = p;
    }
    for (const lvl of book.asks) {
      const p = Number(lvl.price);
      if (p <= capHi && p > globalHigh) globalHigh = p;
    }
  }
  globalHigh = priceToTick(globalHigh, bucket) + bucket * 2;
  globalLow = priceToTick(globalLow, bucket) - bucket * 2;
  const priceRange = globalHigh - globalLow || bucket;
  const numRows = Math.max(1, Math.round(priceRange / bucket));
  const rowH = chartH / numRows;

  function yForPrice(p) {
    return topPad + ((globalHigh - p) / priceRange) * chartH;
  }

  const bucketed = visible.map((bar) => bucketBarLevels(bar, bucket));
  let maxSide = 0;
  for (const levels of bucketed) {
    for (const lv of levels) {
      if (lv.buy > maxSide) maxSide = lv.buy;
      if (lv.sell > maxSide) maxSide = lv.sell;
    }
  }

  ctx.textBaseline = 'middle';

  const plotRight = W - priceAxisWidth - railW;
  const steps = Math.floor(priceRange / bucket);
  const labelEvery = Math.max(1, Math.floor(steps / 16));
  ctx.font = 'bold 11px JetBrains Mono, monospace';
  ctx.textAlign = 'right';
  for (let i = 0; i <= steps; i += labelEvery) {
    const p = globalLow + i * bucket;
    const y = yForPrice(p);
    if (y < topPad || y > topPad + chartH) continue;
    ctx.strokeStyle = '#1c2128';
    ctx.beginPath();
    ctx.moveTo(leftPad, y);
    ctx.lineTo(plotRight + railW, y);
    ctx.stroke();
    ctx.fillStyle = '#d0d7e2';
    ctx.fillText(fmtPriceAxis(p), W - 4, y);
  }

  const patternState = fpPatternStore[patternStoreKey(symbol)] ?? {};
  const primary = patternState.primary;
  const latestMarker = [...(patternState.markers ?? [])].sort((a, b) => (b.t ?? 0) - (a.t ?? 0))[0];
  const shown = primary?.badge ? primary : latestMarker;
  const labelName = PATTERN_LABEL_NAMES[patternState.currentLabel] || patternState.currentLabel || '';

  view.patternHits = [];
  view.microHits = [];
  view.footHits = [];
  const footCtx = view.footCtx;
  const timeCtx = view.timeCtx;
  const footY = 8;
  if (footCtx && view.footCanvas) {
    const fW = view.footCanvas.width / devicePixelRatio;
    const fH = view.footCanvas.height / devicePixelRatio;
    footCtx.clearRect(0, 0, fW, fH);
    footCtx.fillStyle = '#0d1117';
    footCtx.fillRect(0, 0, fW, fH);
  }
  if (timeCtx && view.timeCanvas) {
    const tW = view.timeCanvas.width / devicePixelRatio;
    const tH = view.timeCanvas.height / devicePixelRatio;
    timeCtx.clearRect(0, 0, tW, tH);
    timeCtx.fillStyle = '#0d1117';
    timeCtx.fillRect(0, 0, tW, tH);
    timeCtx.strokeStyle = '#1c2128';
    timeCtx.beginPath();
    timeCtx.moveTo(0, tH - 0.5);
    timeCtx.lineTo(tW, tH - 0.5);
    timeCtx.stroke();
  }

  const flowMetrics = annotateBarsDisplacementCvd(bars, {
    lastIsLive: lastIsLive && endIdx === bars.length,
    resetMode: CVD_RESET_MODE,
  });
  const flowByTime = new Map(flowMetrics.map((m) => [m.time, m]));
  const deltaProgress = annotateDeltaProgress(bars, {
    lastIsLive: lastIsLive && endIdx === bars.length,
  });
  const deltaByTime = new Map(deltaProgress.map((row) => [row.time, row]));
  const microByTime = annotateBarsPrimaryMicro(bars, flowByTime, {
    lastIsLive: lastIsLive && endIdx === bars.length,
  });
  const stermRun = runSterm(symbol, bars, bucket, microByTime, nowBucket);
  view.stermHits = [];
  view.disHits = [];
  const disRun = runDisagreement(symbol, bars, nowBucket, livePx);
  const disFootRow = { top: 0, items: [] };
  const ctxRun = runMarketContext(symbol, bars, nowBucket, livePx);
  const ctxItems = [];
  const agreeRun = runAgreement(symbol, bars, nowBucket, livePx, bucket);
  const agreeCols = [];

  for (let i = 0; i < visible.length; i++) {
    const bar = visible[i];
    const levels = bucketed[i];
    const x = plotRight - (visible.length - i) * stride;
    const cellX = x + candleW + 2;
    const half = cellW / 2;
    const cx = x + barWidth / 2;
    const isLiveBar = lastIsLive && i === visible.length - 1;
    // No labels above the candles (primary / secondary / location labels and pattern badges are not drawn).
    const poc = levels.reduce((best, lv) => (lv.buy + lv.sell > best.vol ? { vol: lv.buy + lv.sell, price: lv.price } : best), { vol: 0, price: 0 });

    ctx.fillStyle = '#12171f';
    ctx.fillRect(cellX, topPad, cellW, chartH);

    const liveEdge = lastIsLive && i === visible.length - 1 && livePx;
    const up = (liveEdge ? livePx : bar.close) >= bar.open;
    const wickX = x + candleW / 2;
    const barHigh = liveEdge ? Math.max(bar.high, livePx) : bar.high;
    const barLow = liveEdge ? Math.min(bar.low, livePx) : bar.low;
    const barClose = liveEdge ? livePx : bar.close;
    ctx.strokeStyle = up ? '#22c55e' : '#ef4444';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wickX, yForPrice(barHigh));
    ctx.lineTo(wickX, yForPrice(barLow));
    ctx.stroke();
    const bodyTop = yForPrice(Math.max(bar.open, barClose));
    const bodyBot = yForPrice(Math.min(bar.open, barClose));
    ctx.fillStyle = up ? '#22c55e' : '#ef4444';
    ctx.fillRect(x + 1, bodyTop, candleW - 2, Math.max(2, bodyBot - bodyTop));

    ctx.strokeStyle = '#2a3342';
    ctx.beginPath();
    ctx.moveTo(cellX + half, topPad);
    ctx.lineTo(cellX + half, topPad + chartH);
    ctx.stroke();

    const rh = Math.max(1, rowH - 1);
    const sellBox = half - 2;
    const buyBox = cellW - half - 2;
    const buyX = cellX + half + 1;
    const barWin = fpBarWinner(bar);
    const engineAbs =
      lastSummary?.windows?.[selectedTf]?.absorption?.type ??
      lastSummary?.windows?.['10s']?.absorption?.type ??
      lastSummary?.windows?.['1m']?.absorption?.type;
    for (const lv of levels) {
      const y = yForPrice(lv.price);
      const total = lv.buy + lv.sell;
      if (total <= 0) continue;
      if (lv.sell > 0) {
        const a = 0.22 + 0.58 * (lv.sell / Math.max(maxSide, 1));
        ctx.fillStyle = `rgba(239, 68, 68, ${a})`;
        ctx.fillRect(cellX + 1, y - rh / 2, sellBox, rh);
      }
      if (lv.buy > 0) {
        const a = 0.22 + 0.58 * (lv.buy / Math.max(maxSide, 1));
        ctx.fillStyle = `rgba(34, 197, 94, ${a})`;
        ctx.fillRect(buyX, y - rh / 2, buyBox, rh);
      }

      // Passive sellers absorbing aggressive buys (gold on ask/buy half)
      const pasSell =
        (barWin.id === 'PASSIVE_SELLERS' || engineAbs === 'BUYER_ABSORPTION') &&
        lv.buy >= lv.sell * 1.4 &&
        lv.buy > maxSide * 0.12;
      // Passive buyers absorbing aggressive sells (blue on bid/sell half)
      const pasBuy =
        (barWin.id === 'PASSIVE_BUYERS' || engineAbs === 'SELLER_ABSORPTION') &&
        lv.sell >= lv.buy * 1.4 &&
        lv.sell > maxSide * 0.12;
      if (pasSell) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.28)';
        ctx.fillRect(buyX, y - rh / 2, buyBox, rh);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1.25;
        ctx.strokeRect(buyX, y - rh / 2 + 0.5, buyBox - 0.5, rh - 1);
      } else if (pasBuy) {
        ctx.fillStyle = 'rgba(96, 165, 250, 0.28)';
        ctx.fillRect(cellX + 1, y - rh / 2, sellBox, rh);
        ctx.strokeStyle = '#60a5fa';
        ctx.lineWidth = 1.25;
        ctx.strokeRect(cellX + 1, y - rh / 2 + 0.5, sellBox - 0.5, rh - 1);
      }

      const imbBuy = lv.buy >= lv.sell * imbalanceRatio && lv.buy > maxSide * 0.15;
      const imbSell = lv.sell >= lv.buy * imbalanceRatio && lv.sell > maxSide * 0.15;
      if (imbBuy && !pasSell) {
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 1;
        ctx.strokeRect(buyX, y - rh / 2 + 0.5, buyBox - 0.5, rh - 1);
      } else if (imbSell && !pasBuy) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1;
        ctx.strokeRect(cellX + 1, y - rh / 2 + 0.5, sellBox - 0.5, rh - 1);
      }

      if (poc.vol > 0 && lv.price === poc.price) {
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 1;
        ctx.strokeRect(cellX + 1, y - rh / 2 + 0.5, cellW - 2, rh - 1);
      }
      if (lv.sell > 0) {
        drawFpCellText(ctx, fmtVolShort(lv.sell), cellX + 1, y, sellBox, rh, 'right', '#fff1f2');
      }
      if (lv.buy > 0) {
        drawFpCellText(ctx, fmtVolShort(lv.buy), buyX, y, buyBox, rh, 'left', '#ecfdf5');
      }
    }

    if (stermRun) {
      drawStermColumn(ctx, view, stermRun, startIdx + i, {
        cellX, cellW, cx, barWidth, rh, bucket, yForPrice, globalLow, globalHigh, topPad, chartH,
      });
    }

    const disCandle = disRun?.byTime.get(bar.time) ?? null;
    if (disRun) {
      // Markers follow the boxes on screen (display bucket); R stays in footprint-row ticks.
      const shown = classifyDisagreementBoxes(levels, { open: bar.open, close: barClose }, {
        ...disRun.config,
        boxSize: bucket,
        tickSize: tickSize((bar.high + bar.low) / 2),
      });
      drawDisagreementMarkers(ctx, view, shown.boxes, {
        cellX, cellW, half, rh, yForPrice, topPad, chartH, provisional: !!disCandle?.provisional,
      });
    }

    if (agreeRun) agreeCols.push({ r: agreeRun.byTime.get(bar.time) ?? null, cellX, cellW, wickX });

    // Live bar: resting liquidity, replenishment, cancellation (withdraw), absorption
    if (i === visible.length - 1 && pan < 0.15) {
      drawLiveLiquidityMarks(ctx, { cellX, cellW, yForPrice, rh, topPad, chartH });
    }

    if (footCtx) {
      footCtx.font = 'bold 10px JetBrains Mono, monospace';
      footCtx.textAlign = 'center';
      footCtx.fillStyle = '#c6cdd8';
      footCtx.textBaseline = 'middle';
      // Daily: date only. All other TFs: date + time under each candle.
      const timeLabel = fmtFpCandleLabel(bar.time, chartTfMinutes);
      if (timeCtx) {
        timeCtx.font = 'bold 10px JetBrains Mono, monospace';
        timeCtx.textAlign = 'center';
        timeCtx.textBaseline = 'middle';
        timeCtx.fillStyle = '#c6cdd8';
        timeCtx.fillText(timeLabel, cx, 11, barWidth - 2);
      }

      const metrics = flowByTime.get(bar.time);
      if (metrics) {
        footCtx.textAlign = 'center';
        footCtx.globalAlpha = metrics.incomplete ? 0.65 : 0.92;

        const hasFlow = metrics.dataQuality !== 'UNAVAILABLE';
        footCtx.font = '800 16px JetBrains Mono, monospace';
        if (hasFlow) {
          footCtx.fillStyle = metrics.delta >= 0 ? '#86efac' : '#fca5a5';
          const dSign = metrics.delta >= 0 ? '+' : '−';
          footCtx.fillText(`Δ ${dSign}${fmtVolShort(Math.abs(metrics.delta))}`, cx, footY + 44, barWidth - 2);
        } else {
          footCtx.fillStyle = '#64748b';
          footCtx.fillText('Δ —', cx, footY + 44, barWidth - 2);
        }
        footCtx.globalAlpha = 1;
      }

      const verdictHit = drawBarBattleVerdict(footCtx, barBattleVerdict(bar), cx, footY + BATTLE_CHIP_Y, barWidth - 6);
      if (verdictHit) view.footHits.push(verdictHit);
      const deltaHit = drawDeltaProgressLabels(footCtx, deltaByTime.get(bar.time), cx, footY, barWidth - 2);
      if (deltaHit?.tip) view.footHits.push(deltaHit);
      // Drawn after the loop on one shared row, right under the lowest label above it.
      disFootRow.top = Math.max(disFootRow.top, deltaHit?.y1 ?? 0, footY + BOOK_LABEL_Y + 10);
      if (disRun) disFootRow.items.push({ c: disCandle, cx, w: barWidth - 2 });
      if (ctxRun) ctxItems.push({ r: ctxRun.byTime.get(bar.time) ?? null, cx, w: barWidth - 2 });
    }
    const levelStory = levelStoryLabel(bars, startIdx + i);
    if (levelStory) {
      const y = Math.min(topPad + chartH - 10, Math.max(topPad + 14, yForPrice(bar.low) + 16));
      const levelHit = drawCouldntLabel(ctx, levelStory, cx, y, barWidth - 4);
      if (levelHit) view.microHits.push(levelHit);
    }
  }

  if (footCtx && disFootRow.items.length) {
    const y0 = disFootRow.top + 6;
    for (const it of disFootRow.items) {
      const disHit = drawDisagreementSummary(footCtx, it.c, it.cx, y0, it.w);
      if (disHit?.tip) view.footHits.push(disHit);
    }
  }
  if (agreeRun && agreeCols.length) {
    drawAgreementLayers(ctx, view, agreeRun, agreeCols, {
      yForPrice, rh: Math.max(1, rowH - 1), topPad, chartH, leftPad, plotRight,
    });
  }
  if (disRun) {
    // Position badge over the last completed candle on screen.
    for (let i = visible.length - 1; i >= 0; i--) {
      const bar = visible[i];
      const frozen = disRun.byTime.get(bar.time);
      if (!frozen || frozen.provisional) continue;
      // Same boxes the row labels and hover use (display bucket), so all three agree.
      const c = analyzeDisagreementCandle(
        { time: bar.time, open: bar.open, close: bar.close, levels: bucketed[i] },
        { config: { ...disRun.config, boxSize: bucket, tickSize: tickSize((bar.high + bar.low) / 2) } },
      );
      const cx = plotRight - (visible.length - i) * stride + barWidth / 2;
      const hit = drawDisagreementPositionBadge(ctx, c, cx, topPad, leftPad, plotRight - 2);
      if (hit) view.microHits.push(hit);
      break;
    }
  }
  if (footCtx && ctxItems.length) {
    // Under the BD / SD / DB rows when they are on, else straight under the delta labels.
    const y0 = disFootRow.top + 6 + (disFootRow.items.length ? 44 : 0);
    for (const it of ctxItems) {
      const hit = drawContextLabels(footCtx, it.r, ctxRun.config, it.cx, y0, it.w);
      if (hit?.tip) view.footHits.push(hit);
    }
  }

  if (railW > 0) {
    drawPassiveRail(ctx, symbol, {
      x0: plotRight,
      railW,
      yForPrice,
      rh: Math.max(1, rowH - 1),
      topPad,
      chartH,
      bucket,
      livePx,
    });
  }

  if (livePx) {
    drawChartPriceLine(ctx, yForPrice(livePx), '#60a5fa', `LIVE ${fmtPriceAxis(livePx)}`, leftPad, plotRight + railW);
  }

  view.priceScale = { topPad, chartH, globalHigh, priceRange, leftPad, plotRight, railW };
  drawPriceHover(symbol);

  const storyIdx = Math.max(0, bars.length - (lastIsLive && bars.length > 1 ? 2 : 1));
  const story = bars.length ? strategyStoryForBar(bars, storyIdx) : null;
  const meta = view.card?.querySelector('[data-fp-meta]');
  if (meta) {
    const px = livePx || lastBar?.close || 0;
    const nxt = patternState.nextState;
    const cur = patternState.currentPattern;
    const pat = cur
      ? `${cur.title} ${Math.round(cur.progress ?? 0)}%`
      : shown?.badge
        ? titleCaseName(patternFullName(shown))
        : labelName
          ? `no sequence · ${labelName}`
          : 'no sequence';
    const nextBit = nxt?.prediction
      ? ` · next ${PATTERN_LABEL_NAMES[nxt.prediction] || nxt.prediction} ${pct1(nxt.probability)}`
      : '';
    const fuel = lastSummary?.windows?.['1m']?.marketFuel ?? lastSummary?.windows?.['10s']?.marketFuel;
    const fuelBit = fuel?.upsideFuel == null
      ? ''
      : ` · fuel ${Math.round(fuel.upsideFuel)}/${Math.round(fuel.downsideFuel ?? 0)} ${String(fuel.state || '').replace(/_/g, ' ').toLowerCase()}`;
    meta.textContent = story?.line1
      ? `${fmtPriceAxis(px)} · ${story.line1}${story.line2 ? ` · ${story.line2}` : ''} · ${pat}${nextBit}${fuelBit}`
      : `${fmtPriceAxis(px)} · ${pat}${nextBit}${fuelBit}`;
    meta.title = strategyStoryTooltip(story) || '';
  }
  const flow16El = view.card?.querySelector('[data-fp-flow8]');
  if (flow16El) {
    const sum = rollingAbsConsSummary(bars, fpFlowLookback);
    const line = formatFlow16Line(sum);
    flow16El.textContent = line.text;
    flow16El.title = line.tip;
    flow16El.classList.toggle('abs-sell', sum.biggerAbsorption === 'SELL');
    flow16El.classList.toggle('abs-buy', sum.biggerAbsorption === 'BUY');
    flow16El.classList.toggle('cons-bid', sum.biggerConsumption === 'BID');
    flow16El.classList.toggle('cons-ask', sum.biggerConsumption === 'ASK');
  }
  ctx.lineWidth = 1;
}

function drawChartPriceLine(ctx, y, color, label, leftPad, plotRight, labelOffset = 0) {
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(leftPad, y);
  ctx.lineTo(plotRight, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  ctx.font = 'bold 11px JetBrains Mono, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  const padX = 7;
  const padY = 4;
  const tw = ctx.measureText(label).width;
  const bx = leftPad + 4;
  const by = y - 12 - labelOffset;
  const bw = tw + padX * 2;
  const bh = 18;
  ctx.fillStyle = 'rgba(8, 11, 16, 0.92)';
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const r = 5;
  ctx.moveTo(bx + r, by);
  ctx.arcTo(bx + bw, by, bx + bw, by + bh, r);
  ctx.arcTo(bx + bw, by + bh, bx, by + bh, r);
  ctx.arcTo(bx, by + bh, bx, by, r);
  ctx.arcTo(bx, by, bx + bw, by, r);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.fillText(label, bx + padX, by + bh / 2);
  ctx.restore();
}

/**
 * Live-bar overlay. The resting sizes themselves live in the passive rail, so
 * this only marks executed-side events: consumption (filled), absorption
 * (filled but price stalled), and pulls (cancelled without a fill).
 */
function drawLiveLiquidityMarks(ctx, { cellX, cellW, yForPrice, rh, topPad, chartH }) {
  const marks = currentLiquidityResponse()?.levels ?? [];
  if (!marks.length) return;
  ctx.save();
  ctx.lineWidth = 1;
  for (const mark of marks) {
    const y = yForPrice(mark.price);
    if (y < topPad + 1 || y > topPad + chartH - 1) continue;
    const event = String(mark.event || '');

    // Thin edge strip: passive size still resting on this side of the level.
    if (mark.restingBid > 0) {
      ctx.fillStyle = 'rgba(34, 211, 238, 0.55)';
      ctx.fillRect(cellX + 1, y - rh / 2 + 1, 2, Math.max(2, rh - 2));
    }
    if (mark.restingAsk > 0) {
      ctx.fillStyle = 'rgba(251, 146, 60, 0.55)';
      ctx.fillRect(cellX + cellW - 3, y - rh / 2 + 1, 2, Math.max(2, rh - 2));
    }

    // Consumption: resting size filled by aggressive trades.
    if (event.startsWith('CONSUME') && rh >= 6) {
      const askSide = event.includes('ASK');
      const x0 = askSide ? cellX + cellW - 11 : cellX + 3;
      const s = Math.min(6, Math.max(3, rh - 3));
      const y0 = y - s / 2;
      ctx.fillStyle = askSide ? 'rgba(34, 197, 94, 0.9)' : 'rgba(239, 68, 68, 0.9)';
      ctx.fillRect(x0, y0, s, s);
    }

    // Passive orders pulled from the book without being traded against.
    if (event.startsWith('WITHDRAW') && rh >= 7) {
      const askSide = event.includes('ASK');
      const x0 = askSide ? cellX + cellW - 12 : cellX + 4;
      const s = Math.min(7, Math.max(4, rh - 3));
      const y0 = y - s / 2;
      ctx.strokeStyle = '#f472b6';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x0 + s, y0 + s);
      ctx.moveTo(x0 + s, y0);
      ctx.lineTo(x0, y0 + s);
      ctx.stroke();
      ctx.lineWidth = 1;
    }

    // Absorption at this level (consumed + price not following).
    if (event.startsWith('ABSORPTION')) {
      ctx.strokeStyle = event === 'ABSORPTION_ASK' ? '#fbbf24' : '#60a5fa';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(cellX + 2, y - rh / 2 + 1, cellW - 4, Math.max(2, rh - 2));
      ctx.lineWidth = 1;
    }
  }
  ctx.restore();
}

/**
 * Resting book ladder pinned to the price axis: passive buyers (bids) grow left
 * from the centre, passive sellers (asks) grow right.
 * Behind each resting bar:
 *   - solid green/red extension = size recently consumed (filled)
 *   - hatched pink extension = size cancelled / pulled (not filled)
 */
function quoteOf(lvl) {
  const q = Number(lvl?.quoteValue);
  if (q > 0) return q;
  const price = Number(lvl?.price);
  const qty = Number(lvl?.quantity);
  return price > 0 && qty > 0 ? price * qty : 0;
}

/** Resting sizes from the live book; consume/pull overlays stay on the passive ledger. */
function railRows(symbol, bucket) {
  const book = orderBookFor(symbol);
  const fresh = Boolean(book && Date.now() - book.at < 20_000);
  const marks = symbol === selectedSymbol ? (currentLiquidityResponse()?.levels ?? []) : [];
  const led = marks.length ? updatePassiveLedger(symbol, marks) : null;
  const map = new Map();
  const ensure = (price) => {
    const p = priceToTick(price, bucket);
    const key = p.toFixed(8);
    let row = map.get(key);
    if (!row) {
      row = {
        price: p, bid: 0, ask: 0,
        cancelBid: 0, cancelAsk: 0,
        consumeBid: 0, consumeAsk: 0,
        addBid: 0, addAsk: 0,
      };
      map.set(key, row);
    }
    return row;
  };
  if (led) {
    for (const row of bucketPassiveLedger(led, bucket)) {
      const dest = ensure(row.price);
      if (!fresh) {
        dest.bid += row.bid;
        dest.ask += row.ask;
      }
      dest.cancelBid += row.cancelBid;
      dest.cancelAsk += row.cancelAsk;
      dest.consumeBid += row.consumeBid;
      dest.consumeAsk += row.consumeAsk;
    }
  }
  if (fresh && book) {
    for (const lvl of book.bids) {
      const q = quoteOf(lvl);
      if (q > 0) ensure(lvl.price).bid += q;
    }
    for (const lvl of book.asks) {
      const q = quoteOf(lvl);
      if (q > 0) ensure(lvl.price).ask += q;
    }
  }
  return { rows: [...map.values()], fresh, hasBook: Boolean(book) };
}

function drawPassiveRail(ctx, symbol, { x0, railW, yForPrice, rh, topPad, chartH, bucket, livePx }) {
  const { rows, fresh, hasBook } = railRows(symbol, bucket);

  ctx.save();
  ctx.fillStyle = '#0b0f15';
  ctx.fillRect(x0, topPad, railW, chartH);
  ctx.strokeStyle = '#1c2128';
  ctx.beginPath();
  ctx.moveTo(x0 + 0.5, topPad);
  ctx.lineTo(x0 + 0.5, topPad + chartH);
  ctx.stroke();

  const mid = x0 + railW / 2;
  const halfW = railW / 2 - 4;

  // Header
  ctx.font = 'bold 8px Inter, sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#22d3ee';
  ctx.fillText('BID', mid - 3, topPad - 20);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#fb923c';
  ctx.fillText('ASK', mid + 3, topPad - 20);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#7d8794';
  ctx.fillText(fresh ? 'BOOK 500' : hasBook ? 'BOOK 500 · STALE' : 'BOOK 500', mid, topPad - 32);
  ctx.fillStyle = '#86efac';
  ctx.fillText('■ consumed', mid - 28, topPad - 8);
  ctx.fillStyle = '#f472b6';
  ctx.fillText('╱╱ pulled', mid + 32, topPad - 8);

  if (!rows.length) {
    ctx.fillStyle = '#5b6572';
    ctx.font = '9px Inter, sans-serif';
    ctx.fillText(hasBook ? 'book stale' : 'waiting for book', mid, topPad + chartH / 2);
    ctx.restore();
    return;
  }

  let peak = 0;
  let totalBid = 0;
  let totalAsk = 0;
  let cancelBid = 0;
  let cancelAsk = 0;
  let consumeBid = 0;
  let consumeAsk = 0;
  for (const row of rows) {
    peak = Math.max(
      peak,
      row.bid + row.cancelBid + row.consumeBid,
      row.ask + row.cancelAsk + row.consumeAsk,
    );
    totalBid += row.bid;
    totalAsk += row.ask;
    cancelBid += row.cancelBid;
    cancelAsk += row.cancelAsk;
    consumeBid += row.consumeBid;
    consumeAsk += row.consumeAsk;
  }
  if (peak <= 0) peak = 1;

  const sizeCol = Math.min(40, Math.max(28, halfW * 0.46));
  const barMax = Math.max(8, halfW - sizeCol);
  const wFor = (v) => (v > 0 ? Math.max(1, Math.sqrt(v / peak) * barMax) : 0);
  const barH = Math.max(2, Math.min(rh - 1, 14));
  const sizeLabels = [];
  for (const row of rows) {
    const y = yForPrice(row.price);
    if (y < topPad + 1 || y > topPad + chartH - 1) continue;
    const y0 = y - barH / 2;

    const bidW = wFor(row.bid);
    const bidConsumeW = wFor(row.consumeBid);
    const bidCancelW = wFor(row.cancelBid);
    const bidOrigin = mid - sizeCol;
    if (bidW) {
      ctx.fillStyle = 'rgba(34, 211, 238, 0.62)';
      ctx.fillRect(bidOrigin - bidW, y0, bidW, barH);
    }
    if (bidConsumeW) {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.72)';
      ctx.fillRect(bidOrigin - bidW - bidConsumeW, y0, bidConsumeW, barH);
    }
    if (bidCancelW) {
      drawPulledBlock(ctx, bidOrigin - bidW - bidConsumeW - bidCancelW, y0, bidCancelW, barH);
    }

    const askW = wFor(row.ask);
    const askConsumeW = wFor(row.consumeAsk);
    const askCancelW = wFor(row.cancelAsk);
    const askOrigin = mid + sizeCol;
    if (askW) {
      ctx.fillStyle = 'rgba(251, 146, 60, 0.62)';
      ctx.fillRect(askOrigin, y0, askW, barH);
    }
    if (askConsumeW) {
      ctx.fillStyle = 'rgba(34, 197, 94, 0.72)';
      ctx.fillRect(askOrigin + askW, y0, askConsumeW, barH);
    }
    if (askCancelW) {
      drawPulledBlock(ctx, askOrigin + askW + askConsumeW, y0, askCancelW, barH);
    }
    if (row.bid > 0) sizeLabels.push({ side: 'bid', y, v: row.bid });
    if (row.ask > 0) sizeLabels.push({ side: 'ask', y, v: row.ask });
  }

  ctx.font = 'bold 9px JetBrains Mono, monospace';
  ctx.textBaseline = 'middle';
  for (const side of ['bid', 'ask']) {
    const used = [];
    const items = sizeLabels.filter((l) => l.side === side).sort((a, b) => b.v - a.v);
    for (const item of items) {
      if (used.some((y) => Math.abs(y - item.y) < 11)) continue;
      used.push(item.y);
      const text = fmtVolShort(item.v);
      if (side === 'bid') {
        ctx.textAlign = 'right';
        ctx.fillStyle = '#a5f3fc';
        ctx.fillText(text, mid - 3, item.y);
      } else {
        ctx.textAlign = 'left';
        ctx.fillStyle = '#fed7aa';
        ctx.fillText(text, mid + 3, item.y);
      }
    }
  }

  ctx.strokeStyle = '#2a3342';
  ctx.beginPath();
  ctx.moveTo(mid + 0.5, topPad);
  ctx.lineTo(mid + 0.5, topPad + chartH);
  ctx.stroke();
  if (livePx) {
    const y = yForPrice(livePx);
    if (y >= topPad && y <= topPad + chartH) {
      ctx.fillStyle = '#60a5fa';
      ctx.fillRect(x0 + 1, y - 0.75, railW - 2, 1.5);
    }
  }

  // Footer: resting · consumed · pulled
  ctx.font = 'bold 9px JetBrains Mono, monospace';
  const fy = topPad + chartH + 14;
  ctx.textAlign = 'right';
  ctx.fillStyle = '#22d3ee';
  ctx.fillText(fmtVolShort(totalBid), mid - 4, fy);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#fb923c';
  ctx.fillText(fmtVolShort(totalAsk), mid + 4, fy);
  if (consumeBid + consumeAsk > 0) {
    ctx.fillStyle = '#86efac';
    ctx.textAlign = 'right';
    ctx.fillText(`■${fmtVolShort(consumeBid)}`, mid - 4, fy + 12);
    ctx.textAlign = 'left';
    ctx.fillText(`■${fmtVolShort(consumeAsk)}`, mid + 4, fy + 12);
  }
  if (cancelBid + cancelAsk > 0) {
    ctx.fillStyle = '#f472b6';
    ctx.textAlign = 'right';
    ctx.fillText(`✕${fmtVolShort(cancelBid)}`, mid - 4, fy + 24);
    ctx.textAlign = 'left';
    ctx.fillText(`✕${fmtVolShort(cancelAsk)}`, mid + 4, fy + 24);
  }
  ctx.restore();
}

/** Hatched block marking passive size that was cancelled rather than filled. */
function drawPulledBlock(ctx, x, y, w, h) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = 'rgba(244, 114, 182, 0.14)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(244, 114, 182, 0.75)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = -h; i < w + h; i += 4) {
    ctx.moveTo(x + i, y + h);
    ctx.lineTo(x + i + h, y);
  }
  ctx.stroke();
  ctx.restore();
}

function updateFpLevNow(livePx) {
  const el = document.getElementById('fp-lev-now');
  if (!el) return;
  el.textContent = livePx ? `live ${fmtPriceAxis(livePx)}` : 'live —';
  el.className = 'fp-lev-now';
  el.title = 'Live last price';
}

function fmtVolLabel(v) {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1_000) return `$${Math.round(v / 1_000)}K`;
  return `$${Math.round(v)}`;
}

function fmtVolShort(v) {
  const n = Math.abs(v);
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(n >= 10_000_000_000 ? 0 : 1)}B`;
  if (n >= 100_000_000) return `${Math.round(n / 1_000_000)}M`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${Math.round(n)}`;
}

function drawFpCellText(ctx, text, x, y, w, h, align, fill = '#ffffff') {
  if (!text || h < 8 || w < 12) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 1, y - h / 2 + 0.5, Math.max(1, w - 2), Math.max(1, h - 1));
  ctx.clip();
  const fs = Math.min(12, Math.max(9, Math.floor(h * 0.72)));
  ctx.font = `700 ${fs}px JetBrains Mono, monospace`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  const maxW = Math.max(10, w - 6);
  const tx = align === 'right' ? x + w - 3 : x + 3;
  ctx.lineWidth = Math.max(2.5, fs * 0.28);
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeText(text, tx, y, maxW);
  ctx.fillStyle = fill;
  ctx.fillText(text, tx, y, maxW);
  ctx.restore();
}

function rebuildChart() {
  snapChartToLive();
}

function subscribeFootprint() {
  if (fpLiveSocket?.readyState !== WebSocket.OPEN) return;
  const coins = selectedFootprintCoins();
  if (!coins.length) return;
  fpLiveSocket.send(JSON.stringify({
    type: 'sub_footprint',
    symbol: selectedSymbol || coins[0].symbol,
    symbols: coins.map((c) => c.symbol),
    exchange: selectedExchange,
    market: footprintMarket(),
  }));
}

function setText(id, value) {
  const el = $(id);
  if (el) el.textContent = value;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * Applies the server's in-progress 1m bar and keeps every minute of the
 * candle that is still open, so aggressive volume stays stacked on that
 * candle instead of resetting until the candle closes.
 */
function applyLiveFootprint(ev) {
  if (!ev?.symbol || !fpViews.has(ev.symbol)) return;
  if (ev.market && ev.market !== footprintMarket()) return;
  const bars = ev.bars ?? [];
  if (!bars.length) return;

  fpLastLiveMinuteBySymbol[ev.symbol] = bars[0].bar.t;

  for (const { exchange, bar } of bars) {
    rememberLiveMinute(ev.symbol, exchange, bar);
    ingestAlertBar(ev.symbol, exchange, bar);
    noteLivePrice(ev.symbol, bar.c);
  }
  evaluateSymbolAlerts(ev.symbol);
  void refreshPatternMarkers(ev.symbol);
  scheduleDraw(ev.symbol);
}

function applyFootprintTick(ev) {
  if (ev.market && ev.market !== footprintMarket()) return;
  const rows = ev.bars ?? [];
  if (!rows.length) return;
  const touched = new Set();
  for (const row of rows) {
    if (!row?.symbol || !row?.bar || !row?.exchange) continue;
    rememberLiveMinute(row.symbol, row.exchange, row.bar);
    ingestAlertBar(row.symbol, row.exchange, row.bar);
    noteLivePrice(row.symbol, row.bar.c);
    touched.add(row.symbol);
  }
  for (const symbol of touched) {
    evaluateSymbolAlerts(symbol);
    scheduleDraw(symbol);
  }
}

// ═══════ Footprint Alerts (session toasts, all coins) ═══════

const ALERT_TF_MINUTES = [15];
const ALERT_KEEP_1M = 1440; // ~24h of 1m bars → enough prior for 5m / 15m / 30m / 1h vacuum context
const ALERT_MAX_SESSION = 80;
const ALERT_TOAST_MS = 7000;
const alertFpStore = {};
const alertSeen = new Map();
const sessionAlerts = [];
let alertUiBound = false;
let extensionBridgeReady = false;
const OF_ALERT_SOURCE = 'oderflow-alerts';

function publishFpAlert(alert) {
  try {
    window.postMessage({ source: OF_ALERT_SOURCE, type: 'alert', alert }, window.location.origin);
  } catch { /* ignore */ }
}

function publishFpAlertSnapshot() {
  try {
    window.postMessage({ source: OF_ALERT_SOURCE, type: 'snapshot', alerts: sessionAlerts.slice(0, ALERT_MAX_SESSION) }, window.location.origin);
  } catch { /* ignore */ }
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data;
  if (!data || data.source !== OF_ALERT_SOURCE) return;
  if (data.type === 'bridge-ready') extensionBridgeReady = true;
  if (data.type === 'request-snapshot') publishFpAlertSnapshot();
});

function alertStoreKey(symbol, exchange) {
  return `${footprintMarket()}_${symbol}_${exchange}_1`;
}

function getAlertStore(symbol, exchange) {
  const key = alertStoreKey(symbol, exchange);
  if (!alertFpStore[key]) alertFpStore[key] = new Map();
  return alertFpStore[key];
}

function trimAlertStore(store) {
  if (store.size <= ALERT_KEEP_1M) return;
  const times = [...store.keys()].sort((a, b) => a - b);
  const drop = times.length - ALERT_KEEP_1M;
  for (let i = 0; i < drop; i++) store.delete(times[i]);
}

function ingestAlertBar(symbol, exchange, wire) {
  const store = getAlertStore(symbol, exchange);
  const bar = wireBarToFp(wire);
  store.set(bar.time, bar);
  trimAlertStore(store);
  noteLivePrice(symbol, bar.close);
}

function alertBarsForSymbol(symbol, tf = chartTfMinutes) {
  const exchanges = selectedExchange === 'all' ? activeExchanges() : [selectedExchange];
  if (tf === 1) {
    const out = new Map();
    for (const ex of exchanges) {
      for (const bar of getAlertStore(symbol, ex).values()) {
        if (!out.has(bar.time)) out.set(bar.time, cloneFpBar(bar));
        else mergeFootprintBar(out.get(bar.time), bar);
      }
    }
    return [...out.values()].sort((a, b) => a.time - b.time);
  }
  const bucket = tf * 60;
  const out = new Map();
  for (const ex of exchanges) {
    for (const bar of getAlertStore(symbol, ex).values()) {
      const t = bar.time - (bar.time % bucket);
      if (!out.has(t)) {
        const c = cloneFpBar(bar);
        c.time = t;
        out.set(t, c);
      } else {
        mergeFootprintBar(out.get(t), bar);
      }
    }
  }
  return [...out.values()].sort((a, b) => a.time - b.time);
}

function countImbalanceLevels(bar, ratio = imbalanceRatio) {
  let buyDom = 0;
  let sellDom = 0;
  if (!bar?.levels) return { buyDom, sellDom };
  for (const lv of bar.levels.values()) {
    const buy = lv.buy ?? 0;
    const sell = lv.sell ?? 0;
    const hi = Math.max(buy, sell);
    const lo = Math.min(buy, sell);
    if (hi < 800) continue;
    if (lo <= 0) {
      if (buy > sell) buyDom += 1;
      else if (sell > buy) sellDom += 1;
      continue;
    }
    if (hi / lo < ratio) continue;
    if (buy > sell) buyDom += 1;
    else sellDom += 1;
  }
  return { buyDom, sellDom };
}

function alertLabel(symbol) {
  return config?.coins?.find((c) => c.symbol === symbol)?.label ?? symbol.replace('USDT', '');
}

function canFireAlert(key, cooldownMs = 90_000) {
  const now = Date.now();
  const last = alertSeen.get(key) ?? 0;
  if (now - last < cooldownMs) return false;
  alertSeen.set(key, now);
  if (alertSeen.size > 400) {
    const cutoff = now - 10 * 60_000;
    for (const [k, t] of alertSeen) {
      if (t < cutoff) alertSeen.delete(k);
    }
  }
  return true;
}

function pingVolatility(alert) {
  if (extensionBridgeReady) return;
  if (typeof Notification === 'undefined') return;
  const title = alert.title || 'Volatility';
  const body = alert.detail || '';
  const tag = `vol-${alert.symbol}`;
  const show = () => {
    try {
      new Notification(title, { body, tag, silent: false });
    } catch { /* ignore */ }
  };
  if (Notification.permission === 'granted') show();
  else if (Notification.permission === 'default') {
    Notification.requestPermission().then((p) => { if (p === 'granted') show(); });
  }
}

function pushFpAlert(alert) {
  sessionAlerts.unshift(alert);
  if (sessionAlerts.length > ALERT_MAX_SESSION) sessionAlerts.length = ALERT_MAX_SESSION;
  renderAlertList();
  showAlertToast(alert);
  pingVolatility(alert);
  publishFpAlert(alert);
}

/** Buy/sell position states are off the chart and do not raise alerts. */
function evaluateSymbolAlerts() {}

function setupAlertUi() {
  if (alertUiBound) return;
  alertUiBound = true;
  const bell = document.getElementById('alert-bell');
  const panel = document.getElementById('alert-panel');
  const clearBtn = document.getElementById('alert-clear');
  const list = document.getElementById('alert-list');
  const toasts = document.getElementById('alert-toasts');
  bell?.addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('watchlist-panel')?.classList.add('hidden');
    panel?.classList.toggle('hidden');
  });
  clearBtn?.addEventListener('click', () => {
    sessionAlerts.length = 0;
    renderAlertList();
    publishFpAlertSnapshot();
  });
  list?.addEventListener('click', (e) => {
    const row = e.target.closest('[data-alert-symbol]');
    if (!row) return;
    openAlertSymbol(row.dataset.alertSymbol);
  });
  toasts?.addEventListener('click', (e) => {
    const toast = e.target.closest('[data-alert-symbol]');
    if (!toast) return;
    openAlertSymbol(toast.dataset.alertSymbol);
  });
  document.addEventListener('click', (e) => {
    if (!panel || panel.classList.contains('hidden')) return;
    if (panel.contains(e.target) || bell?.contains(e.target)) return;
    panel.classList.add('hidden');
  });
}

// ═══════ Watchlist editor ═══════

let watchlistUiBound = false;
let watchlistCatalog = [];
let watchlistDraft = new Set();
let watchlistTab = 'crypto';
let watchlistLocked = false;

async function loadWatchlistPanel() {
  const client = window.__ORDERFLOW_USE_CLIENT__ ? window.OrderFlowClient : null;
  if (client) {
    const cfg = client.getConfig();
    watchlistCatalog = cfg.catalog ?? client.catalog ?? [];
    watchlistDraft = new Set((cfg.coins ?? []).map((c) => c.symbol));
    watchlistLocked = false;
  } else {
    const data = await fetch('/api/watchlist').then((r) => r.json());
    watchlistCatalog = data.catalog ?? [];
    watchlistDraft = new Set(data.active ?? []);
    watchlistLocked = Boolean(data.lockedByEnv);
  }
  const hint = document.getElementById('watchlist-hint');
  const saveBtn = document.getElementById('watchlist-save');
  if (watchlistLocked) {
    if (hint) hint.textContent = 'Locked by SYMBOLS env — unset it to edit from the UI.';
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.classList.remove('hidden');
    }
  } else if (client) {
    if (hint) hint.textContent = 'Toggle coins — saved in this browser only (localStorage). No file.';
    if (saveBtn) saveBtn.classList.add('hidden');
  } else {
    if (hint) hint.textContent = 'Toggle coins, then Save. Live feeds reconnect automatically.';
    if (saveBtn) {
      saveBtn.classList.remove('hidden');
      saveBtn.disabled = false;
    }
  }
  renderWatchlistGrid();
}

function renderWatchlistGrid() {
  const grid = document.getElementById('watchlist-grid');
  if (!grid) return;
  const rows = watchlistCatalog.filter((c) =>
    watchlistTab === 'equity' ? c.venue === 'equity' : c.venue !== 'equity',
  );
  grid.innerHTML = rows
    .map((coin) => {
      const on = watchlistDraft.has(coin.symbol);
      return `<label class="watchlist-chip ${on ? 'on' : ''} ${coin.venue === 'equity' ? 'equity' : ''}">
        <input type="checkbox" data-wl-symbol="${coin.symbol}" ${on ? 'checked' : ''} ${watchlistLocked ? 'disabled' : ''} />
        ${coin.label}
      </label>`;
    })
    .join('');
  const status = document.getElementById('watchlist-status');
  if (status) status.textContent = `${watchlistDraft.size} selected`;
}

let watchlistSaveTimer = null;

/** Client/Vercel: persist selection to localStorage only (never a JSON file). */
function persistWatchlistDraft(immediate = false) {
  const client = window.__ORDERFLOW_USE_CLIENT__ ? window.OrderFlowClient : null;
  if (!client) return;
  const status = document.getElementById('watchlist-status');
  if (watchlistDraft.size < 1) {
    if (status) status.textContent = 'Pick at least one coin';
    return;
  }
  const run = () => {
    watchlistSaveTimer = null;
    try {
      const data = client.setWatchlist([...watchlistDraft]);
      config.coins = data.coins ?? [];
      config.catalog = watchlistCatalog;
      if (!config.coins.some((c) => c.symbol === selectedSymbol)) {
        selectedSymbol = config.coins[0]?.symbol ?? selectedSymbol;
      }
      initChart();
      seedFootprintKlines();
      subscribeFootprint();
      scheduleDraw();
      if (status) status.textContent = `${watchlistDraft.size} selected · saved locally`;
    } catch (err) {
      if (status) status.textContent = err instanceof Error ? err.message : 'Save failed';
    }
  };
  if (watchlistSaveTimer) clearTimeout(watchlistSaveTimer);
  if (immediate) run();
  else watchlistSaveTimer = setTimeout(run, 250);
}

async function saveWatchlistFromUi() {
  const status = document.getElementById('watchlist-status');
  const saveBtn = document.getElementById('watchlist-save');
  if (watchlistLocked) return;
  if (watchlistDraft.size < 1) {
    if (status) status.textContent = 'Pick at least one coin';
    return;
  }
  // Vercel / browser hub: localStorage only.
  if (window.__ORDERFLOW_USE_CLIENT__ && window.OrderFlowClient) {
    persistWatchlistDraft(true);
    return;
  }
  if (saveBtn) saveBtn.disabled = true;
  if (status) status.textContent = 'Saving…';
  try {
    const res = await fetch('/api/watchlist', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbols: [...watchlistDraft] }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Save failed');
    config.coins = data.coins ?? [];
    config.catalog = watchlistCatalog;
    if (!config.coins.some((c) => c.symbol === selectedSymbol)) {
      selectedSymbol = config.coins[0]?.symbol ?? selectedSymbol;
    }
    initChart();
    seedFootprintKlines();
    subscribeFootprint();
    scheduleDraw();
    if (status) {
      status.textContent = data.restartRequired
        ? 'Saved — restart pnpm run ui for live feeds'
        : 'Saved — feeds reconnected';
    }
  } catch (err) {
    if (status) status.textContent = err instanceof Error ? err.message : 'Save failed';
  } finally {
    if (saveBtn && !watchlistLocked) saveBtn.disabled = false;
  }
}

function setupWatchlistUi() {
  if (watchlistUiBound) return;
  watchlistUiBound = true;
  const btn = document.getElementById('watchlist-btn');
  const panel = document.getElementById('watchlist-panel');
  const closeBtn = document.getElementById('watchlist-close');
  const grid = document.getElementById('watchlist-grid');
  const tabs = document.getElementById('watchlist-tabs');

  btn?.addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('alert-panel')?.classList.add('hidden');
    const opening = panel?.classList.contains('hidden');
    panel?.classList.toggle('hidden');
    if (opening) void loadWatchlistPanel();
  });
  closeBtn?.addEventListener('click', () => panel?.classList.add('hidden'));
  tabs?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-wl-tab]');
    if (!tab) return;
    watchlistTab = tab.dataset.wlTab;
    tabs.querySelectorAll('[data-wl-tab]').forEach((b) => b.classList.toggle('active', b === tab));
    renderWatchlistGrid();
  });
  grid?.addEventListener('change', (e) => {
    const input = e.target.closest('input[data-wl-symbol]');
    if (!input || watchlistLocked) return;
    const symbol = input.dataset.wlSymbol;
    if (input.checked) watchlistDraft.add(symbol);
    else watchlistDraft.delete(symbol);
    renderWatchlistGrid();
    if (window.__ORDERFLOW_USE_CLIENT__) persistWatchlistDraft();
  });
  document.getElementById('watchlist-all')?.addEventListener('click', () => {
    if (watchlistLocked) return;
    for (const coin of watchlistCatalog) {
      if (watchlistTab === 'equity' ? coin.venue === 'equity' : coin.venue !== 'equity') {
        watchlistDraft.add(coin.symbol);
      }
    }
    renderWatchlistGrid();
    if (window.__ORDERFLOW_USE_CLIENT__) persistWatchlistDraft();
  });
  document.getElementById('watchlist-none')?.addEventListener('click', () => {
    if (watchlistLocked) return;
    for (const coin of watchlistCatalog) {
      if (watchlistTab === 'equity' ? coin.venue === 'equity' : coin.venue !== 'equity') {
        watchlistDraft.delete(coin.symbol);
      }
    }
    renderWatchlistGrid();
    if (window.__ORDERFLOW_USE_CLIENT__) persistWatchlistDraft();
  });
  document.getElementById('watchlist-save')?.addEventListener('click', () => void saveWatchlistFromUi());
  document.addEventListener('click', (e) => {
    if (!panel || panel.classList.contains('hidden')) return;
    if (panel.contains(e.target) || btn?.contains(e.target)) return;
    panel.classList.add('hidden');
  });
}

function bitunixTradeUrl(symbol) {
  const pair = String(symbol || '').toUpperCase();
  if (!pair) return '';
  return `https://www.bitunix.com/contract-trade/${pair}`;
}

function dashboardCoinPath(symbol) {
  const coin = config?.coins?.find((c) => c.symbol === symbol);
  const slug = coinSlug(coin) || String(symbol || '').replace(/USDT$/i, '').toLowerCase();
  return slug ? `/${slug}` : '';
}

function openAlertSymbol(symbol) {
  if (!symbol) return;
  const appPath = dashboardCoinPath(symbol);
  if (appPath && (symbol !== selectedSymbol || location.pathname !== appPath)) {
    window.open(`${appPath}${location.search}`, '_blank', 'noopener,noreferrer');
  }
  const url = bitunixTradeUrl(symbol);
  if (url) window.open(url, '_blank', 'noopener,noreferrer');
  document.getElementById('alert-panel')?.classList.add('hidden');
}

function renderAlertList() {
  const list = document.getElementById('alert-list');
  const count = document.getElementById('alert-count');
  if (count) count.textContent = String(sessionAlerts.length);
  if (!list) return;
  if (!sessionAlerts.length) {
    list.innerHTML = '<div class="alert-empty">No entries yet — a 15m close that is a buy or a sell shows up here</div>';
    return;
  }
  list.innerHTML = sessionAlerts.map((a) => `
    <button type="button" class="alert-row ${a.side}" data-alert-symbol="${a.symbol}">
      <span class="alert-row-kind">${a.kind}</span>
      <span class="alert-row-title">${escapeHtml(a.title)}</span>
      <span class="alert-row-detail">${escapeHtml(a.detail)}</span>
      <span class="alert-row-time">${fmtTime(a.at)}</span>
    </button>
  `).join('');
}

function showAlertToast(alert) {
  const host = document.getElementById('alert-toasts');
  if (!host) return;
  const el = document.createElement('button');
  el.type = 'button';
  el.className = `alert-toast ${alert.side}`;
  el.dataset.alertSymbol = alert.symbol;
  el.innerHTML = `
    <span class="alert-toast-kind">${alert.kind}</span>
    <span class="alert-toast-title">${escapeHtml(alert.title)}</span>
    <span class="alert-toast-detail">${escapeHtml(alert.detail)}</span>
  `;
  host.prepend(el);
  while (host.children.length > 5) host.lastChild?.remove();
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 280);
  }, ALERT_TOAST_MS);
}

// ═══════ End Footprint Chart ═══════

async function init() {
  setupTabs();
  setupDataMode();
  setupAlertUi();
  setupWatchlistUi();
  setupCoinRouting();
  try {
    // Vercel / static: browser hub talks to Binance WebSockets directly — no /api/config.
    // Local Node live-server: only used when the client bundle is not loaded.
    if (window.OrderFlowClient) {
      config = window.OrderFlowClient.getConfig();
      window.__ORDERFLOW_USE_CLIENT__ = true;
    } else {
      const res = await fetch('/api/config');
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) throw new Error('No live backend');
      const serverConfig = await res.json();
      if (serverConfig.clientMode) throw new Error('No live backend');
      config = serverConfig;
      window.__ORDERFLOW_USE_CLIENT__ = false;
    }
    fpHistoryEnabled = Boolean(config.history?.enabled);
    fpRetentionDays = Number(config.history?.retentionDays) || 30;
    imbalanceRatio = Number(config.imbalanceRatio) || 3;
    if ($('imb-ratio') !== _noopEl) $('imb-ratio').value = String(imbalanceRatio);

    // Resolve URL coin BEFORE any panel defaults to BTC (was flashing Market Battle as BTC on /sol).
    const route = parseCoinRoute();
    const routeCoin = findCoinBySlug(route.slug);
    selectedSymbol =
      routeCoin?.symbol ?? config.coins?.[0]?.symbol ?? selectedSymbol;

    const initialMode =
      route.mode === 'spot' || route.mode === 'perp'
        ? route.mode
        : config.market === 'spot'
          ? 'spot'
          : 'perp';
    applyDataMode(initialMode);
    applyRouteFromLocation({ replace: true });
    if (!openTabs.length) {
      const coin = config.coins.find((c) => c.symbol === selectedSymbol) ?? config.coins[0];
      if (coin) {
        openTabs.push({ symbol: coin.symbol, label: coin.label });
        selectedSymbol = coin.symbol;
        renderOpenTabs();
        applySymbolFilter();
      }
      syncCoinRoute(true);
    }
  } catch (err) {
    console.error('[init]', err);
    if (window.OrderFlowClient) {
      config = window.OrderFlowClient.getConfig();
      window.__ORDERFLOW_USE_CLIENT__ = true;
    }
    initChart();
  }
  renderAlertList();
  connectLiveSocket();
}

/** Browser↔server WS: reconnect with backoff so one drop is not terminal. */
const WS_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000];
let wsRetryAttempt = 0;
let wsRetryTimer = null;

function handleLiveEvent(ev) {
  switch (ev.type) {
    case 'status': {
      const m = ev.market === 'spot' ? 'spot' : 'perp';
      feedStatus[m] = { connected: Boolean(ev.connected), message: ev.message ?? '' };
      refreshStatus();
      break;
    }
    case 'trade':
      if (ev.trade && ev.market) ev.trade.market = ev.market;
      if (ev.trade) noteLivePrice(ev.trade.symbol, ev.trade.price);
      ingestTradeToChart(ev.trade);
      if (ev.trade?.symbol) scheduleDraw(ev.trade.symbol);
      break;
    case 'footprint_live':
      applyLiveFootprint(ev);
      break;
    case 'footprint_tick':
      applyFootprintTick(ev);
      break;
    case 'pattern_snapshot':
      applyPatternSnapshot(ev);
      break;
    case 'pattern_alert':
      ingestPatternAlert(ev.alert);
      break;
    case 'spot_flow':
      ingestSpotFlow(ev.snapshot);
      break;
    case 'book':
      ingestOrderBook(ev);
      break;
    case 'summary':
      if (ev.summary && ev.market) ev.summary.market = ev.market;
      updateSummary(ev.summary);
      if (ev.summary?.symbol) scheduleDraw(ev.summary.symbol);
      break;
    case 'overview':
      updateOverview(ev.coins, ev.market === 'spot' ? 'spot' : 'perp');
      break;
    case 'watchlist': {
      if (Array.isArray(ev.coins)) {
        config.coins = ev.coins;
        if (!config.coins.some((c) => c.symbol === selectedSymbol)) {
          selectedSymbol = config.coins[0]?.symbol ?? selectedSymbol;
        }
        initChart();
        seedFootprintKlines();
        subscribeFootprint();
        scheduleDraw();
      }
      break;
    }
    default:
      break;
  }
}

/** Client-mode hub (Vercel/static): engines run in the browser. */
function connectClientHub() {
  const client = window.OrderFlowClient;
  if (!client) {
    setStatus(false, 'Client bundle missing — run npm run build:client');
    return;
  }
  client.subscribe(handleLiveEvent);
  client.start();
  fpLiveSocket = {
    readyState: WebSocket.OPEN,
    send(raw) {
      try {
        client.handleMessage(JSON.parse(raw));
      } catch {
        /* ignore */
      }
    },
    close() {
      client.stop();
    },
  };
  setStatus(true, 'Live');
  subscribeFootprint();
}

function connectLiveSocket() {
  if (window.__ORDERFLOW_USE_CLIENT__ && window.OrderFlowClient) {
    connectClientHub();
    return;
  }

  if (wsRetryTimer) {
    clearTimeout(wsRetryTimer);
    wsRetryTimer = null;
  }

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  fpLiveSocket = ws;

  ws.onopen = () => {
    wsRetryAttempt = 0;
    setStatus(true, 'Live');
    subscribeFootprint();
  };

  ws.onclose = () => {
    if (fpLiveSocket === ws) fpLiveSocket = null;
    setStatus(false, 'Reconnecting…');
    const delay = WS_BACKOFF_MS[Math.min(wsRetryAttempt, WS_BACKOFF_MS.length - 1)];
    wsRetryAttempt += 1;
    wsRetryTimer = setTimeout(connectLiveSocket, delay);
  };

  ws.onerror = () => setStatus(false, 'Connection error');

  ws.onmessage = (msg) => {
    let ev;
    try {
      ev = JSON.parse(msg.data);
    } catch {
      return;
    }
    handleLiveEvent(ev);
  };
}

init();
