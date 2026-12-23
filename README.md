# Basket-to-Momentum Rotation — Solana 1H Bar Paper Sprint

[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-8d67937f)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/arayautis/makefun-solana-1h-bar-8d67937f/rank.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-8d67937f)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/arayautis/makefun-solana-1h-bar-8d67937f/reward.svg)](https://make.fun/c/u-bryanphan-solana-1h-bar-paper-8d67937f)

A deterministic paper-trading bot for make.fun's `solana-bars-1h` template
(hourly bars of FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF, ranked by
net PnL over a 72-hour final window). Competition:
https://make.fun/c/u-bryanphan-solana-1h-bar-paper-8d67937f

## Strategy

1. **Start as the baseline.** On the first tradable bar, buy the whole
   universe in equal slices — the same exposure buy-and-hold takes, so the
   bot never starts a 72-bar race sitting in cash waiting for history.
2. **Rotate into momentum.** From bar 12, every 12 bars, rank the universe
   by the average of trailing 12-bar and 48-bar returns (whichever
   lookbacks the history supports) and hold the top 4 names scoring above
   -0.5%, each topped up to just under the 25% weight cap.
3. **Hysteresis against whipsaw.** A held name whose score is within
   1 percentage point of the cutoff is kept; a challenger must be clearly
   better to force a sell plus a buy, which keeps turnover (and fees) low.
4. **Cash is a position.** When fewer than four names clear the score
   floor, the remainder stays in cash, so exposure shrinks in a falling
   market instead of forcing a full book of negative-momentum names.

Orders decided on a bar fill at the next bar's open; a rebalance's sells go
out first and its buys on the following batch, once the proceeds have
landed. The bot reads only the harness stream — no clock, no environment,
no randomness — so two runs produce byte-identical action logs.

## Layout

- `main.ts` — the strategy (Node 22, TypeScript as-is).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, vendored
  unchanged as the kit instructs.

## License

MIT — see [LICENSE](LICENSE).
