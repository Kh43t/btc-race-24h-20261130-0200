# Zigzag Vulture — cbBTC dip buyer for btc-race-24h-20261130-0200

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/Kh43t/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/Kh43t/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

Built for the [make.fun bounty "Race a BTC trading bot live for 24 hours"](https://make.fun/bounty/btc-race-24h-20261130-0200) — a live 24-hour BTC trading race with $100 in USDC at stake.

Long-only bot trading Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute
on-chain bars, in the `agent-fun/bars-replay/v1` replay. Node 22 entrypoint
(`main.ts`, erasable TypeScript, standard library only), integer (BigInt)
math throughout: no clock, no randomness, no network, no files.

## Strategy

Two legs, full-size entries (100% of cash), one open position at a time.

- **Shallow leg (mean reversion):** buy when the close *crosses* 85 bps
  below the 70-bar SMA of closes. Exit at +220 bps over average cost,
  at −100 bps under it, or after 720 bars. A cross fires once per dip
  episode: the leg re-arms only after the close recovers above the trigger.
  **Latch:** after one shallow stop-loss the leg is off for the rest of the
  window, so a grinding downtrend cannot re-buy the same falling knife.
- **Deep leg (washout):** buy when the close crosses 450 bps below the
  rolling 300-bar high of closes. Exit at +240 bps, −250 bps, or after
  720 bars. Fires only on a real washout day; takes precedence when both
  legs trigger while flat.
- **Late-entry rule:** no new entries in the final 40 bars. A trade
  entered that late has almost no time to reach its take-profit before the
  window's flatten, so its expected value is the round-trip cost. Exits
  still run to the end.
- No decisions before 45 bars. Max slippage: buys 100 bps, sells 300 bps.
  Order client ids `zv-b<n>` / `zv-s<n>`.

Position values are compared in quote units with the exact divisor
10^(qty_scale + price_scale − quote_scale) read from hello, so the exit
math cannot be off by a power of ten. The SMA comparison is done on the
sum of closes (no division truncation): close × 70 × 10000 < smaSum × 9915.

## Results (offline simulator, faithful to the RULES market spec)

Same parameters on all five known dev windows — every window positive:

| window | net PnL | trades | max DD |
|--------|--------:|-------:|-------:|
| 0200 (this race, dev) | +$20.21 | 2 | 1.01% |
| 1444 | +$20.36 | 2 | 1.52% |
| 0603 | +$22.50 | 4 | 1.76% |
| 0828 | +$9.22 | 4 | 2.62% |
| 2314 | +$12.26 | 4 | 1.33% |

Worst window +$9.22. The numbers sit on a plateau, not a fitted peak:
dip 80–85 bps, SMA 70, TP 200–220 bps all keep every window positive,
while bounce confirmation, wider stop-losses and scale-in entries were
tested and rejected (they lose on the V-days or on this window).

## Local grade (kit `grade-local`, process driver)

- **net PnL +US$20.217663** (return +2.022%), 2 trades, win rate 100%,
  max drawdown 1.0049%, fees $0.81. Guardrails met.
- L1 regrade reproduced byte for byte. The grade matches the offline
  simulator to the cent, which validates the simulator's market model.
- result_sha256
  `b4d5aeeac0499a4325c2003887a032066f585a1c3795abe9a6b7e1dc1d1c9a1a`
  (server runs Node 22.23.4, so the server sha will differ — the score
  should match).
- action_log_sha256
  `9d1a2e73c9c0c9fa0b43d0a4479b9248338e735ee5dfc3e2461740bdaa52d2dc`
