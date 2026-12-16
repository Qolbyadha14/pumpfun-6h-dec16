# Pump.fun 6H Paper Sprint (Dec 16) — Second-Wind Bot

Entry for the make.fun bounty
[Pump.fun 6H Paper Sprint (Dec 16): Free Entry, Top 10 Paid](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911).

![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)
![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/Qolbyadha14/pumpfun-6h-dec16/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/Qolbyadha14/pumpfun-6h-dec16/reward.svg)

## Strategy

Deterministic paper-trading bot (`main.ts`, Node 22, vendored make.fun
replay SDK in `vendor/`). Local replay of the dev window showed chasing
young or mature momentum bleeds — the crowd is exit liquidity — while
one pattern paid: the **second wind**. A coin that already ran
(virtual quote ≥ 36 SOL), pulled back 30–60% from its peak, and is
rising again (≥ +10% over 75 slots, buy share ≥ 50%, ≥ 8 distinct
buyers in 150 slots, creator has not sold) gets real size, up to
0.35 SOL bounded by the 1%-of-real-reserve order cap.

Exits: −10% stop, 10% trailing drop once +15% was seen, 40% trims at
+60% steps, stale/time stops. Because second winds are rare, a pace
filler places tiny 0.012 SOL young-frenzy probes only when the
distinct-coin count falls behind the 20-coin round-trip guardrail
schedule, reserving position slots for second winds.

Dev-window local grade (`grade-local`, process driver): net PnL
+0.460 SOL, 46 distinct coins, max drawdown 1.9%, guardrails met.

Paper money only; no real funds are traded.
