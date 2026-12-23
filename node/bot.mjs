// Red River Steady Equities — live US equities bot for predicted-stocks-week-01.
// Paper markets on https://api.predicted.gg; agent key only from CT_API_KEY
// in the local environment, never committed. Every race order is tagged
// client_order_id = mf1.<commit8>.<n> with a persisted counter.
//
// Five NYSE sessions: 2026-12-23, 12-24 (early close 18:00Z), 12-28, 12-29,
// 12-30. Scored by annualized MPPM(gamma=10), which taxes variance hard, so
// the book stays small and cash-ballasted:
//   * 8 liquid names picked each morning by intraday momentum score
//     (return vs prev close + last-hour slope, public 5m chart; defensive
//     equal basket fallback), SPY always kept as anchor.
//   * Gross target 35% of equity (18% if SPY down >0.7% intraday), no leverage.
//   * Tranche 1 = 60% of target after a 10-minute settle; tranche 2 = 40%
//     about an hour later, only if the day is not losing >0.2%.
//   * Flat every night: sell every position from 20 minutes before close.
//     No overnight gap risk across the holiday/weekend splits.
//   * Restart-safe: per-day phase flags + order counter persist in state.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.BOT_STATE_FILE || new URL('./bot-state.json', import.meta.url).pathname;
const UNIVERSE = ['SPY', 'QQQ', 'AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META',
  'AVGO', 'JPM', 'XOM', 'UNH', 'COST', 'LLY'];
const DEFENSIVE = ['SPY', 'JPM', 'UNH', 'XOM', 'COST', 'MSFT', 'AAPL', 'LLY'];
const PICKS = 8;
const TARGET_EXPOSURE = 0.35;
const RISK_OFF_EXPOSURE = 0.18;
const TRANCHE1_SHARE = 0.6;
const SESSIONS = [
  { date: '2026-12-23', open: '2026-12-23T14:30:00Z', close: '2026-12-23T21:00:00Z' },
  { date: '2026-12-24', open: '2026-12-24T14:30:00Z', close: '2026-12-24T18:00:00Z' },
  { date: '2026-12-28', open: '2026-12-28T14:30:00Z', close: '2026-12-28T21:00:00Z' },
  { date: '2026-12-29', open: '2026-12-29T14:30:00Z', close: '2026-12-29T21:00:00Z' },
  { date: '2026-12-30', open: '2026-12-30T14:30:00Z', close: '2026-12-30T21:00:00Z' },
];

if (!KEY) { console.error('CT_API_KEY is required (local environment only)'); process.exit(1); }
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) { console.error('RACE_COMMIT8 must be 8 hex chars'); process.exit(1); }

function log(event, fields = {}) { console.log(JSON.stringify({ at: new Date().toISOString(), event, ...fields })); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadState() {
  if (existsSync(STATE_FILE)) {
    try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* fresh below */ }
  }
  return { seq: 0, days: {}, orders: [] };
}
function saveState(state) { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 300) }; }
  if (!res.ok) throw new Error(`HTTP ${res.status} ${method} ${path}: ${text.slice(0, 300)}`);
  return data;
}

async function stockClock() {
  const clock = await api('GET', '/v1/clock');
  const stock = (clock.classes || []).find((c) => c.asset_class === 'stock');
  return { session: stock?.session, nextOpen: stock?.next_open, nextClose: stock?.next_close, takesMarket: stock?.takes_market_orders };
}

async function chartScore(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`chart HTTP ${res.status}`);
  const doc = await res.json();
  const result = doc?.chart?.result?.[0];
  const prevClose = result?.meta?.chartPreviousClose ?? result?.meta?.previousClose;
  const closes = (result?.indicators?.quote?.[0]?.close || []).filter((v) => Number.isFinite(v) && v > 0);
  if (!prevClose || closes.length < 3) throw new Error('chart data too thin');
  const last = closes[closes.length - 1];
  const hourAgo = closes[Math.max(0, closes.length - 13)];
  const dayReturn = last / prevClose - 1;
  const hourSlope = last / hourAgo - 1;
  return { symbol, last, dayReturn, hourSlope, score: dayReturn + 0.5 * hourSlope };
}

async function choosePicks() {
  const scored = [];
  for (const symbol of UNIVERSE) {
    try { scored.push(await chartScore(symbol)); }
    catch (err) { log('chart_failed', { symbol, error: String(err.message || err) }); }
    await sleep(250);
  }
  if (scored.length < PICKS) {
    log('fallback_basket', { scored: scored.length });
    return { picks: DEFENSIVE.slice(0, PICKS), spyDayReturn: null, scores: scored };
  }
  const spy = scored.find((s) => s.symbol === 'SPY');
  const ranked = [...scored].sort((a, b) => b.score - a.score);
  const picks = ranked.slice(0, PICKS).map((s) => s.symbol);
  if (!picks.includes('SPY')) picks[picks.length - 1] = 'SPY';
  return { picks, spyDayReturn: spy ? spy.dayReturn : null, scores: scored };
}

async function placeOrder(state, fields) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'stock', time_in_force: 'day', ...fields };
  saveState(state); // persist counter before sending: ids never reused
  const accepted = await api('POST', '/v1/orders', body);
  const record = { clientOrderId, ...fields, orderId: accepted.order?.id, status: accepted.order?.status, at: new Date().toISOString() };
  state.orders.push(record);
  saveState(state);
  log('order', record);
  return accepted;
}

async function buyTranche(state, day, shareOfTarget) {
  const account = await api('GET', '/v1/account');
  const equity = Number(account.equity);
  const perName = (equity * day.exposure * shareOfTarget) / day.picks.length;
  log('buy_tranche', { date: day.date, equity, exposure: day.exposure, shareOfTarget, perName: Number(perName.toFixed(2)), picks: day.picks });
  for (const symbol of day.picks) {
    await placeOrder(state, { symbol, side: 'buy', type: 'market', notional: perName.toFixed(2) });
    await sleep(1200);
  }
}

async function flatten(state, day) {
  const posList = await api('GET', '/v1/positions');
  const positions = (posList.items || []).filter((p) => Number(p.qty) > 0);
  log('flatten', { date: day.date, positions: positions.map((p) => ({ symbol: p.symbol, qty: p.qty })) });
  for (const p of positions) {
    await placeOrder(state, { symbol: p.symbol, side: 'sell', type: 'market', qty: Number(p.qty).toFixed(6) });
    await sleep(1200);
  }
  await sleep(5000);
  const after = await api('GET', '/v1/positions');
  const left = (after.items || []).filter((p) => Number(p.qty) > 0);
  const account = await api('GET', '/v1/account');
  log('flatten_done', { date: day.date, positionsLeft: left.length, equity: account.equity, cash: account.cash, fills: await fillsSoFar() });
}

async function fillsSoFar() {
  try {
    const fills = await api('GET', '/v1/fills?limit=200');
    const items = fills.items || fills.fills || [];
    return items.filter((f) => f.asset_class === 'stock' || !f.asset_class).length;
  } catch (err) {
    log('fills_check_failed', { error: String(err.message || err) });
    return null;
  }
}

async function runDay(state, sess) {
  const openMs = Date.parse(sess.open), closeMs = Date.parse(sess.close);
  const day = state.days[sess.date] ||= { date: sess.date };
  if (day.done) { log('day_already_done', { date: sess.date }); return; }
  if (Date.now() >= closeMs) { log('day_missed_close_passed', { date: sess.date }); day.done = true; saveState(state); return; }

  // Wait for the regular session on the venue clock.
  for (;;) {
    const s = await stockClock();
    log('clock', { date: sess.date, ...s });
    if (s.session === 'regular' && s.takesMarket) break;
    if (Date.now() >= closeMs) { log('day_no_regular_session', { date: sess.date }); day.done = true; saveState(state); return; }
    const waitMs = s.nextOpen ? Math.min(15 * 60_000, Math.max(30_000, Date.parse(s.nextOpen) - Date.now())) : 60_000;
    await sleep(waitMs);
  }

  if (!day.tranche1At) {
    const settleUntil = openMs + 10 * 60_000;
    if (Date.now() < settleUntil) await sleep(settleUntil - Date.now());
    const account = await api('GET', '/v1/account');
    day.startEquity = Number(account.equity);
    const { picks, spyDayReturn, scores } = await choosePicks();
    day.picks = picks;
    day.exposure = spyDayReturn !== null && spyDayReturn < -0.007 ? RISK_OFF_EXPOSURE : TARGET_EXPOSURE;
    log('plan', { date: sess.date, startEquity: day.startEquity, picks, spyDayReturn, exposure: day.exposure, scores });
    saveState(state);
    await buyTranche(state, day, TRANCHE1_SHARE);
    day.tranche1At = new Date().toISOString();
    saveState(state);
    log('tranche1_done', { date: sess.date, fills: await fillsSoFar() });
  }

  if (!day.tranche2Done) {
    const due = Math.min(Date.parse(day.tranche1At) + 60 * 60_000, closeMs - 45 * 60_000);
    if (Date.now() < due) await sleep(due - Date.now());
    if (Date.now() < closeMs - 30 * 60_000) {
      const account = await api('GET', '/v1/account');
      const equity = Number(account.equity);
      const losing = day.startEquity && equity < day.startEquity * 0.998;
      log('tranche2_check', { date: sess.date, equity, startEquity: day.startEquity, losing: Boolean(losing) });
      if (!losing) await buyTranche(state, day, 1 - TRANCHE1_SHARE);
      else log('tranche2_skipped_losing', { date: sess.date });
    } else log('tranche2_skipped_late', { date: sess.date });
    day.tranche2Done = true;
    saveState(state);
    log('tranche2_done', { date: sess.date, fills: await fillsSoFar() });
  }

  if (!day.flattenDone) {
    const from = closeMs - 20 * 60_000;
    if (Date.now() < from) await sleep(from - Date.now());
    if (Date.now() < closeMs - 3 * 60_000) await flatten(state, day);
    else log('flatten_skipped_too_late', { date: sess.date });
    day.flattenDone = true;
    saveState(state);
  }

  const account = await api('GET', '/v1/account');
  day.endEquity = Number(account.equity);
  day.done = true;
  saveState(state);
  log('day_done', { date: sess.date, startEquity: day.startEquity, endEquity: day.endEquity, fills: await fillsSoFar(), orders: state.orders.length });
}

async function main() {
  const state = loadState();
  log('start', { commit8: COMMIT8, stateFile: STATE_FILE, resumedSeq: state.seq });
  for (const sess of SESSIONS) {
    const openMs = Date.parse(sess.open);
    if (!state.days[sess.date]?.done && Date.now() < openMs - 5 * 60_000) {
      log('waiting_for_session', { date: sess.date, opens: sess.open });
      // Sleep in chunks so logs stay fresh and restarts are visible.
      while (Date.now() < openMs - 5 * 60_000) await sleep(Math.min(30 * 60_000, openMs - 5 * 60_000 - Date.now()));
    }
    await runDay(state, sess);
  }
  const account = await api('GET', '/v1/account');
  log('all_done', { equity: account.equity, cash: account.cash, fills: await fillsSoFar(), orders: state.orders.length });
}

main().catch((err) => { log('fatal', { error: String(err.message || err) }); process.exit(1); });
