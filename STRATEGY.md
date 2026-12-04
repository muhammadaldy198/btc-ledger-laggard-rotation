# BTC Ledger Laggard Rotation

The bot trades ETH, SOL and RAY against BTC with a deliberately low-turnover
mean-reversion rotation.

- After every 12 completed 15-minute steps, starting with the step-16 review,
  rank the three assets by the negative of their trailing 5-step return. The
  largest score is the recent laggard.
- When flat, buy 99% of total holdings in the laggard on the next step. The
  1% cash buffer prevents a later rotation buy from being rejected for
  insufficient BTC.
- While holding, rotate only when another asset's laggard score exceeds the
  held asset's score by more than 1.2 percentage points. Sell 100% first and
  decide the replacement buy on the following step, after the sell proceeds
  have returned to cash.
- There is no discretionary stop-loss or take-profit. Exits are rotations, so
  the bot avoids paying the 0.3% trade fee on short-lived noise.

The implementation is deterministic, uses no network or external state, holds
on malformed input, and answers exactly once per input line. Pending orders
are tracked per asset and only treated as filled at that asset's next-step
candle; a missing candle leaves the prior position state unchanged.

Local practice grading with the supplied kit (`--driver process`) produced a
score of 1,102,186,048,856 pBTC, final BTC of 1,140,693,981,017 pBTC, worst
drawdown of 33,758 ppm, 5 trades, and 0 rejected decisions. The kit replay
reproduced byte for byte. Practice performance does not guarantee the final
window.
