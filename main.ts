// Pump.fun 6H paper sprint bot: second-wind dip re-ignition + filler.
//
// Deterministic: no network, no random, no clock. Local replay of the
// dev window showed chasing young/mature momentum bleeds (the crowd is
// exit liquidity), while one pattern paid: a coin that already ran
// (virtual quote >=36 SOL), pulled back 30-60% from its peak, and is
// rising again (>=+10% over 75 slots, buy share >=50%, >=8 buyers in
// 150 slots) -- the second wind. Those get real size (up to 0.35 SOL,
// bounded by the 1%-of-real-reserve order cap). Exits: -10% stop, 10%
// trailing drop once +15% was seen, +60% steps trim 40%, stale/time
// stops. Because second winds are rare (~7 per 6h), a pace filler
// places tiny 0.012 SOL young-frenzy probes only when the distinct-
// coin count falls behind the 20-coin guardrail schedule, reserving
// position slots for second winds. Bonding-curve price scales with
// virtual_quote^2, so returns come from virtual-quote ratios squared.

import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const MIN_STAKE = 11_000_000n; // 0.011 SOL, above the 0.01 round-trip bar
const DIP_STAKE = 350_000_000n;
const FILLER_STAKE = 12_000_000n;
const STOP = -0.10;
const TRAIL_ARM = 0.15;
const TRAIL_DROP = 0.10;
const TAKE = 3.0;
const MAX_HOLD = 12_000; // slots, about 80 minutes
const STALE = 1_000;
const STALE_RET = 0.03;
const TRIM_AT = 0.60;
const SLIPPAGE_BPS = 1_500;

interface HistRow { slot: number; vq: number; isBuy: boolean; user: string; quote: number }
interface Info { create: number; hist: HistRow[]; creator: string; peakVq: number; devSold: boolean }
interface Held { entrySlot: number; entryVq: number; peakVq: number; trims: number }

const info = new Map<string, Info>();
const held = new Map<string, Held>();
const traded = new Set<string>();
let firstSlot: number | null = null;

function flow(hist: HistRow[], slot: number, window: number) {
  let buyVol = 0;
  let sellVol = 0;
  const buyers = new Set<string>();
  for (const h of hist) {
    if (h.slot <= slot - window) continue;
    if (h.isBuy) { buyVol += h.quote; buyers.add(h.user); } else { sellVol += h.quote; }
  }
  return { buyVol, sellVol, buyers };
}

function velocity(hist: HistRow[], slot: number, lookback: number, vq: number): number | null {
  for (let i = hist.length - 1; i >= 0; i--) {
    if (hist[i].slot <= slot - lookback) return (vq / hist[i].vq) ** 2 - 1;
  }
  return null;
}

function ingest(batch: Batch): string[] {
  const touched: string[] = [];
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      info.set(e.mint, {
        create: e.slot, hist: [], creator: e.creator,
        peakVq: Number(e.virtual_quote_reserves), devSold: false,
      });
    } else if (e.event === 'TradeEvent') {
      const vq = Number(e.virtual_quote_reserves);
      let inf = info.get(e.mint);
      if (!inf) {
        inf = { create: e.slot, hist: [], creator: e.creator, peakVq: vq, devSold: false };
        info.set(e.mint, inf);
      }
      inf.hist.push({ slot: e.slot, vq, isBuy: e.is_buy, user: e.user, quote: Number(e.quote_amount) });
      if (inf.hist.length > 600) inf.hist = inf.hist.slice(-600);
      if (vq > inf.peakVq) inf.peakVq = vq;
      if (!e.is_buy && e.user === inf.creator) inf.devSold = true;
      touched.push(e.mint);
    }
  }
  return touched;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (firstSlot === null) firstSlot = slot;
  const touched = ingest(batch);
  const caps = state.hello.caps;
  const tx = state.txFeeLamports();
  let free = state.freeCashLamports();
  const orders: OrderInput[] = [];
  const pendingMints = new Set([...state.pending.values()].map((p) => p.order.mint));

  for (const mint of [...held.keys()]) {
    if (!state.positions.has(mint) && !pendingMints.has(mint)) held.delete(mint);
  }
  for (const mint of state.positions.keys()) {
    if (!held.has(mint)) {
      const vq = Number(state.curves.get(mint)?.virtual_quote_reserves ?? 1n) || 1;
      held.set(mint, { entrySlot: slot, entryVq: vq, peakVq: vq, trims: 0 });
    }
  }

  // Exits and trims.
  for (const [mint, pos] of state.positions) {
    if (orders.length >= caps.max_orders_per_batch) break;
    if (pendingMints.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || curve.virtual_quote_reserves === 0n) continue;
    const meta = held.get(mint)!;
    const vq = Number(curve.virtual_quote_reserves);
    if (vq > meta.peakVq) meta.peakVq = vq;
    const ret = (vq / meta.entryVq) ** 2 - 1;
    const peakRet = (meta.peakVq / meta.entryVq) ** 2 - 1;
    const drop = 1 - (vq / meta.peakVq) ** 2;
    const age = slot - meta.entrySlot;
    if (meta.trims < 2 && ret >= TRIM_AT * (meta.trims + 1)) {
      meta.trims += 1;
      orders.push({
        side: 'sell', mint,
        token_amount: (pos.token_amount * 40n) / 100n || 1n,
        max_slippage_bps: SLIPPAGE_BPS,
      });
      free -= tx;
      continue;
    }
    if (ret <= STOP || (peakRet >= TRAIL_ARM && drop >= TRAIL_DROP)
        || ret >= TAKE || age >= MAX_HOLD || (age >= STALE && ret < STALE_RET)) {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SLIPPAGE_BPS });
      free -= tx;
    }
  }

  // Entries: second winds first, then pace filler.
  let slotsFree = caps.max_open_positions - state.committedPositionCount();
  const elapsed = slot - firstSlot;
  // Guardrail schedule for a 6h window (~54k slots): stay ahead of it.
  const target = Math.min(24, 4 + (24 * elapsed) / 54_000);
  const needFiller = traded.size < target;
  const dips: { score: number; mint: string }[] = [];
  const fillers: { score: number; mint: string }[] = [];
  for (const mint of new Set(touched)) {
    if (state.positions.has(mint) || traded.has(mint) || pendingMints.has(mint)) continue;
    const curve = state.curves.get(mint);
    const inf = info.get(mint);
    if (!curve || !inf || curve.complete || inf.devSold) continue;
    const vq = Number(curve.virtual_quote_reserves);
    const real = Number(curve.real_quote_reserves);
    const age = slot - inf.create;
    const dropPeak = inf.peakVq ? 1 - (vq / inf.peakVq) ** 2 : 0;
    if (inf.peakVq >= 36 * SOL && dropPeak >= 0.30 && dropPeak <= 0.60
        && real >= 3 * SOL && real <= 60 * SOL && age <= 30_000) {
      const { buyVol, sellVol, buyers } = flow(inf.hist, slot, 150);
      const vel = velocity(inf.hist, slot, 75, vq);
      if (buyVol + sellVol > 0 && buyers.size >= 8
          && buyVol / (buyVol + sellVol) >= 0.50
          && vel !== null && vel >= 0.10) {
        dips.push({ score: dropPeak + vel, mint });
        continue;
      }
    }
    if (needFiller && age <= 60 && real >= 1.2 * SOL) {
      const { buyVol, sellVol, buyers } = flow(inf.hist, slot, 60);
      if (buyVol + sellVol > 0 && buyers.size >= 6
          && buyVol / (buyVol + sellVol) >= 0.65) {
        fillers.push({ score: buyers.size, mint });
      }
    }
  }
  dips.sort((a, b) => b.score - a.score);
  for (const { mint } of dips) {
    if (slotsFree <= 0 || orders.length >= caps.max_orders_per_batch) break;
    const cap = state.maxBuyLamports(mint);
    const stake = [cap, DIP_STAKE, free / 3n].reduce((a, b) => (a < b ? a : b));
    if (stake < MIN_STAKE || free < stake + tx) continue;
    orders.push({ side: 'buy', mint, quote_lamports: stake, max_slippage_bps: SLIPPAGE_BPS });
    traded.add(mint);
    free -= stake + tx;
    slotsFree -= 1;
  }
  fillers.sort((a, b) => b.score - a.score);
  for (const { mint } of fillers) {
    // Keep at least two slots open for second winds.
    if (slotsFree <= 2 || orders.length >= caps.max_orders_per_batch) break;
    if (traded.size >= target) break;
    const cap = state.maxBuyLamports(mint);
    const stake = cap < FILLER_STAKE ? cap : FILLER_STAKE;
    if (stake < MIN_STAKE || free < stake + tx) continue;
    orders.push({ side: 'buy', mint, quote_lamports: stake, max_slippage_bps: SLIPPAGE_BPS });
    traded.add(mint);
    free -= stake + tx;
    slotsFree -= 1;
  }
  return orders;
}

await runBot({ onBatch });

