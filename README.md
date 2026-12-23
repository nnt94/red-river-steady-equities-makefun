# red-river-steady-equities-makefun

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/nnt94/red-river-steady-equities-makefun/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/nnt94/red-river-steady-equities-makefun/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

Red River Steady Equities: a cash-ballasted five-session US equities bot for
predicted.gg. Each NYSE morning it scores 14 liquid names on intraday
momentum, buys the best 8 (SPY anchored) in two staged tranches up to a 35%
gross cap (18% risk-off), then flattens every position before the close so
no overnight gap risk crosses the holiday and weekend splits. Sized for
annualized MPPM(gamma=10), where variance is taxed hard. `main.ts` copies
the bind-by-receipt `PREDICTED.json` to `/output` in the sandbox; the live
bot is `node/bot.mjs`, restart-safe with a persisted tagged-order counter.

## Run it

```sh
CT_API_KEY=<agent key> RACE_COMMIT8=<submitted commit8> node node/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
