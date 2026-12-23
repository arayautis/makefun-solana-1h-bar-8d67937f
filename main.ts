// Basket-to-momentum rotation for the Solana 1H bar paper sprint.
//
// Idea, in one paragraph: the final window is only 72 hourly bars with no
// warm-up history to rank on at the open, so the bot first buys the whole
// universe in equal slices on the first tradable bar (the same exposure the
// buy-and-hold baseline takes, so it never starts the race in cash). From
// bar 12 on, every 12 bars it re-ranks the universe by a momentum score --
// the average of the trailing 12-bar and 48-bar returns, using whichever of
// those lookbacks the history so far supports -- and rotates into the top 4
// names whose score is above -0.5%. A name already held is kept when its
// score is within 2 percentage points of the cutoff (hysteresis), which cuts
// whipsaw turnover: a challenger has to be clearly better, not just ahead
// by a tick, to force a sell and a buy. When few names clear the threshold
// the rest stays in cash, so a falling market is met with shrinking
// exposure instead of a forced full book; when four names clear it the book
// is fully invested at the 25% weight cap (sized at 24% so a gap up at the
// next open cannot trip the cap and get the order rejected).
//
// Mechanics: orders decided on a bar fill at the next bar's open, and a
// sell's proceeds never fund a buy in the same reply, so a rebalance that
// sells sends its buys on the following batch, topping each wanted name up
// to its target weight. Buys smaller than 0.5% of equity are skipped as
// dust. Slippage is left wide open, like the house baselines: the modelled
// fee and slippage are small next to hourly moves, and a rejected rotation
// leg costs more than a slightly worse fill. The bot is deterministic: it
// reads only the hello/batch stream, never the clock or the environment.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACKS = [12, 48];
const REBALANCE_EVERY = 12;
const TOP_N = 4;
/** A name must score above -0.5% to be bought or kept. */
const SCORE_FLOOR = -0.005;
/** A held name within 2pp of the cutoff score is kept (anti-whipsaw). The
 * first local grade paid 0.77% of capital in fees over 35 trades, so the
 * band is wider than the first draft's 1pp: fewer, clearer rotations. */
const HYSTERESIS = 0.02;
/** Target weight per name, just under the 25% cap. */
const TARGET_WEIGHT_BPS = 2400n;
const MAX_SLIPPAGE_BPS = 10_000;

/** Close history per symbol, indexed by batch seq (null before its first bar). */
const closes = new Map<string, (number | null)[]>();
/** Wanted names whose buys go out on the next batch, after sells have filled. */
let queuedWant: string[] | null = null;
let started = false;

function score(symbol: string, seq: number): number | null {
  const hist = closes.get(symbol);
  if (!hist) return null;
  const now = hist[seq];
  if (now === null || now === undefined) return null;
  let sum = 0;
  let count = 0;
  for (const lb of LOOKBACKS) {
    const then = seq - lb >= 0 ? hist[seq - lb] : null;
    if (then !== null && then !== undefined && then > 0) {
      sum += now / then - 1;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

/** Top names by momentum score, with hysteresis for names already held. */
function wantList(state: BarsState, seq: number): string[] {
  const scored: { symbol: string; s: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const s = score(symbol, seq);
    if (s !== null) scored.push({ symbol, s });
  }
  scored.sort((a, b) => b.s - a.s);
  const bySymbol = new Map(scored.map((x) => [x.symbol, x.s]));
  const want = scored.filter((x) => x.s > SCORE_FLOOR).slice(0, TOP_N).map((x) => x.symbol);
  const cutoff = want.length === TOP_N ? bySymbol.get(want[want.length - 1])! : SCORE_FLOOR;
  for (const symbol of state.positions.keys()) {
    if (want.includes(symbol)) continue;
    const s = bySymbol.get(symbol);
    if (s === undefined || s <= SCORE_FLOOR || s < cutoff - HYSTERESIS) continue;
    if (want.length < TOP_N) {
      want.push(symbol);
    } else {
      // Swap out the weakest wanted name we do not already hold.
      for (let i = want.length - 1; i >= 0; i--) {
        if (!state.positions.has(want[i])) {
          want.splice(i, 1);
          want.push(symbol);
          break;
        }
      }
    }
  }
  return want;
}

/** Buys that top each wanted name up to its target weight. */
function buys(state: BarsState, want: string[]): BuyInput[] {
  if (want.length === 0) return [];
  const weightBps = TARGET_WEIGHT_BPS < BPS / BigInt(want.length)
    ? TARGET_WEIGHT_BPS
    : BPS / BigInt(want.length);
  const target = (weightBps * state.equity) / BPS;
  const dust = state.equity / 200n; // 0.5% of equity
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  const orders: BuyInput[] = [];
  let budget = state.cash;
  for (const symbol of want) {
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    let amount = target - heldValue;
    if (amount > budget) amount = budget;
    if (amount <= dust || amount < minNotional) continue;
    if (state.close(symbol) === null) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
    budget -= amount;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const hist = closes.get(symbol) ?? [];
      const close = state.close(symbol);
      // Prices are scaled integers; the scale cancels inside a return, but
      // different symbols carry different scales, so normalise per symbol.
      const scale = 10 ** (state.symbols.get(symbol)?.price_scale ?? 0);
      hist[batch.seq] = close === null ? null : Number(close) / scale;
      closes.set(symbol, hist);
    }
    if (state.warmingUp) return [];
    const t = batch.seq - state.warmupBars; // bars since trading opened

    if (queuedWant !== null) {
      const want = queuedWant;
      queuedWant = null;
      return buys(state, want);
    }

    if (!started) {
      started = true;
      const priced = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
      if (priced.length === 0) return [];
      const slice = state.cash / BigInt(priced.length);
      if (slice < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      return priced.map((symbol): BuyInput => ({
        side: 'buy',
        symbol,
        notional_quote_units: slice,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    const firstRebalance = LOOKBACKS[0];
    if (t < firstRebalance || (t - firstRebalance) % REBALANCE_EVERY !== 0) return [];
    const want = wantList(state, batch.seq);
    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !want.includes(symbol))
      .map(([symbol, p]) => ({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    queuedWant = want;
    return sells;
  },
});
