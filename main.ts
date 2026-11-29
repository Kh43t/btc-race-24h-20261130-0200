// "Zigzag Vulture" — a long-only cbBTC dip buyer for the bars-replay race.
//
// Strategy (two legs, full-size entries, integer math throughout):
//  * Shallow leg: when the close crosses 85 bps below the 70-bar SMA of
//    closes, buy with all cash. Exit at +220 bps over average cost,
//    at -100 bps under it, or after 720 bars. One stop-loss latches the
//    leg off for the rest of the window, so a grinding downtrend cannot
//    re-buy the same falling knife again and again.
//  * Deep leg: when the close crosses 450 bps below the rolling 300-bar
//    high of closes, buy with all cash. Exit at +240 bps, -250 bps, or
//    after 720 bars. It fires only on a real washout day and takes
//    precedence when both legs trigger while flat.
//  * No new entries in the final 40 bars: a trade entered that late has
//    almost no time to reach its take-profit before the window's flatten.
//    Exits still run to the end.
//  * A cross fires once per dip episode: each leg re-arms only after the
//    close recovers above its trigger line.
//
// The bot reads every scale from hello and compares positions in quote
// units with the exact divisor 10^(qty_scale + price_scale - quote_scale),
// so the exit math can never be off by a power of ten. No clock, no
// randomness, no network, no files: the same bars always give the same
// orders. Orders speak agent-fun/bars-replay/v1 over NDJSON on stdin/stdout.

import * as readline from "node:readline";

// --- strategy parameters (basis points where noted) -----------------------
const SMA_BARS = 70; // shallow leg anchor: mean of this many closes
const SHALLOW_DIP_BPS = 85n; // buy when close crosses this far under the SMA
const SHALLOW_TP_BPS = 220n; // take profit over average cost
const SHALLOW_SL_BPS = 100n; // stop loss under average cost
const HOLD_BARS = 720; // time exit, in bars
const HIGH_BARS = 300; // deep leg anchor: high of this many past closes
const DEEP_DIP_BPS = 450n; // buy when close crosses this far under the high
const DEEP_TP_BPS = 240n;
const DEEP_SL_BPS = 250n;
const WARMUP_BARS = 45; // no decisions before this many bars seen
const LAST_ENTRY_BAR = 1400; // no new entries in the final 40 bars: a trade
// entered that late has almost no time to reach its take-profit before the
// window's flatten, so its expected value is the round-trip cost. Exits
// still run to the end.
const BUY_SLIP_BPS = 100; // max slippage on buys
const SELL_SLIP_BPS = 300; // max slippage on sells
const BPS = 10000n;

// --- small helpers ---------------------------------------------------------
function sumBig(values: bigint[]): bigint {
  let total = 0n;
  for (const v of values) total += v;
  return total;
}

function maxBig(values: bigint[]): bigint | null {
  let best: bigint | null = null;
  for (const v of values) if (best === null || v > best) best = v;
  return best;
}

// --- bot state -------------------------------------------------------------
type Leg = "shallow" | "deep";

let priceScale = 5;
let qtyScale = 8;
let quoteScale = 6;
let quoteDivisor = 10n ** 7n; // 10^(qty_scale + price_scale - quote_scale)
let started = false;

const closes: bigint[] = []; // every close seen, oldest first
let barsSeen = 0; // bars processed so far (0-based index of the current bar)

let shallowArmed = true;
let deepArmed = true;
let prevShallowBelow = false;
let prevDeepBelow = false;
let shallowLatched = false; // one shallow stop-loss ends the leg
let holdingLeg: Leg | null = null;
let entryBar = -1; // bar the current position's buy filled at
let pendingBuyLeg: Leg | null = null; // buy sent, fill not yet reported

let buyCount = 0;
let sellCount = 0;

// --- decision logic --------------------------------------------------------
function decide(batch: any): any[] {
  const bars = batch.bars ?? [];
  const fills = batch.fills ?? [];
  const account = batch.account ?? {};
  // The bar this batch carries is the bar the reported fills filled at:
  // an order sent on the previous batch fills at this bar's open.
  const barIndex = barsSeen;

  // 1. Learn from the fills of the orders sent on the previous batch.
  for (const fill of fills) {
    if (fill.status !== "filled") {
      if (fill.side === "buy") pendingBuyLeg = null;
      continue;
    }
    if (fill.side === "buy") {
      holdingLeg = pendingBuyLeg;
      entryBar = barIndex;
      pendingBuyLeg = null;
    } else if (fill.side === "sell") {
      holdingLeg = null;
      entryBar = -1;
    }
  }

  // 2. The bar that just closed (this competition has one symbol).
  const bar = bars.find((b: any) => b.symbol === "CBBTC") ?? bars[0];
  if (!bar) return [];
  const close = BigInt(bar.c);
  closes.push(close);
  barsSeen += 1;

  // 3. Warmup: watch, do not trade.
  if (barIndex < WARMUP_BARS) return [];

  // 4. Where we stand, from the account the harness reports.
  const positions = account.positions ?? [];
  const pos = positions.find((p: any) => p.symbol === "CBBTC");
  const qty = pos ? BigInt(pos.qty) : 0n;
  const cost = pos ? BigInt(pos.cost_quote_units) : 0n;
  const cash = BigInt(account.cash_quote_units ?? "0");

  // 5. Holding: exits only. TP / SL compare the position's value at the
  //    close against its cost, both in quote units.
  if (qty > 0n) {
    const leg = holdingLeg ?? "shallow";
    const tp = leg === "shallow" ? SHALLOW_TP_BPS : DEEP_TP_BPS;
    const sl = leg === "shallow" ? SHALLOW_SL_BPS : DEEP_SL_BPS;
    const valueTimes = qty * close * BPS;
    const costTimes = cost * quoteDivisor;
    const held = barIndex - entryBar;
    let exit = false;
    let isStop = false;
    if (valueTimes >= costTimes * (BPS + tp)) {
      exit = true; // take profit
    } else if (valueTimes <= costTimes * (BPS - sl)) {
      exit = true; // stop loss
      isStop = true;
    } else if (held >= HOLD_BARS) {
      exit = true; // time exit
    }
    if (!exit) return [];
    if (isStop && leg === "shallow") shallowLatched = true;
    sellCount += 1;
    return [
      {
        side: "sell",
        client_id: `zv-s${sellCount}`,
        symbol: "CBBTC",
        qty: qty.toString(),
        max_slippage_bps: SELL_SLIP_BPS,
      },
    ];
  }

  // 6. Flat: entries only. The SMA needs a full window of closes.
  if (barIndex > LAST_ENTRY_BAR) return [];
  if (closes.length < SMA_BARS) return [];
  const window = closes.slice(-SMA_BARS);
  const smaSum = sumBig(window);
  // close < mean * (1 - dip)  <=>  close * 70 * 10000 < smaSum * (10000 - dip)
  const shallowBelow =
    close * BigInt(SMA_BARS) * BPS < smaSum * (BPS - SHALLOW_DIP_BPS);
  const past = closes.slice(0, -1).slice(-HIGH_BARS);
  const rollingHigh = maxBig(past);
  const deepBelow =
    rollingHigh !== null &&
    close * BPS < rollingHigh * (BPS - DEEP_DIP_BPS);

  if (!shallowBelow) shallowArmed = true;
  if (!deepBelow) deepArmed = true;
  const crossShallow = !prevShallowBelow && shallowBelow;
  const crossDeep = !prevDeepBelow && deepBelow;
  prevShallowBelow = shallowBelow;
  prevDeepBelow = deepBelow;

  let leg: Leg | null = null;
  if (crossDeep && deepArmed) {
    deepArmed = false;
    leg = "deep";
  } else if (crossShallow && shallowArmed && !shallowLatched) {
    shallowArmed = false;
    leg = "shallow";
  }
  if (leg === null) return [];
  if (cash <= 0n) return [];

  buyCount += 1;
  pendingBuyLeg = leg;
  return [
    {
      side: "buy",
      client_id: `zv-b${buyCount}`,
      symbol: "CBBTC",
      notional_quote_units: cash.toString(),
      max_slippage_bps: BUY_SLIP_BPS,
    },
  ];
}

// --- NDJSON transport ------------------------------------------------------
const rl = readline.createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line: string) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "hello") {
    const symbol = (msg.symbols ?? []).find((s: any) => s.symbol === "CBBTC") ?? msg.symbols[0];
    if (symbol) {
      priceScale = symbol.price_scale;
      qtyScale = symbol.qty_scale;
    }
    if (msg.capital) quoteScale = msg.capital.quote_scale;
    quoteDivisor = 10n ** BigInt(qtyScale + priceScale - quoteScale);
    started = true;
    return;
  }
  if (msg.type === "done") {
    process.exit(0);
  }
  if (msg.type === "batch") {
    // Hello always arrives first, but a batch must always get exactly one
    // reply, so answer with empty orders rather than stay silent.
    const orders = started ? decide(msg) : [];
    process.stdout.write(
      JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n",
    );
  }
});
