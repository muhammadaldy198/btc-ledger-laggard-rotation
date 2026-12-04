// BTC Ledger mean-reversion rotation.
//
// Every 12 completed 15-minute steps (starting after step 4), rank ETH, SOL and
// RAY by the negative of their trailing 5-step return. The laggard is the
// target. A flat bot plans to buy 99% of total holdings in that asset on the
// next step; the remaining 1% is a cash buffer so a later rotation buy is not
// rejected for insufficient BTC after the preceding sell fills. While holding,
// switch only when another asset's laggard score beats the held asset's score
// by more than 1.2 percentage points. There is no discretionary stop: exits
// are rotations, which keeps turnover and the 0.3% trade fee low.

// Deterministic: no clock, randomness, network, or external state is used.
const STEP_MS = 15 * 60_000;
const LOOKBACK = 5;
const REBALANCE_EVERY = 12;
const REBALANCE_OFFSET = 4;
const SWITCH_EDGE = 0.012;
const BUY_PCT = 99;
const ASSETS = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof ASSETS)[number];

const closes = new Map<Asset, Map<number, bigint>>(
  ASSETS.map((asset) => [asset, new Map<number, bigint>()]),
);
let firstTime: number | null = null;
let lastPlannedStep = -1;
let held: Asset | null = null;
const pending = new Map<Asset, { side: "buy" | "sell"; decidedAt: number }>();
let target: Asset | null = null;
let planned: { asset: Asset; earliest: number; latest: number } | null = null;

function isAsset(value: unknown): value is Asset {
  return value === "ETH" || value === "SOL" || value === "RAY";
}

function laggardScore(asset: Asset, step: number): number | null {
  if (firstTime === null) return null;
  const history = closes.get(asset)!;
  const now = history.get(firstTime + step * STEP_MS);
  const before = history.get(firstTime + (step - LOOKBACK) * STEP_MS);
  if (now === undefined || before === undefined || before === 0n) return null;
  // Prices are integer strings; convert only their ratio to a float.
  return -(Number(now) / Number(before) - 1);
}

function planAfterStep(step: number): void {
  if (step < LOOKBACK || step <= lastPlannedStep) return;
  if ((step - REBALANCE_OFFSET) % REBALANCE_EVERY !== 0) return;
  lastPlannedStep = step;

  let best: Asset | null = null;
  let bestScore = -Infinity;
  const scores = new Map<Asset, number>();
  for (const asset of ASSETS) {
    const score = laggardScore(asset, step);
    if (score === null) return;
    scores.set(asset, score);
    if (score > bestScore) {
      bestScore = score;
      best = asset;
    }
  }
  if (best === null) return;

  if (held === null && pending.size === 0) {
    target = best;
    planned = { asset: best, earliest: step + 1, latest: step + 1 };
  } else if (held !== null && scores.get(best)! - scores.get(held)! > SWITCH_EDGE) {
    target = best;
  }
}

function decide(line: string): object {
  let candle: { asset?: unknown; t?: unknown; close?: unknown };
  try {
    candle = JSON.parse(line);
  } catch {
    return { action: "hold" };
  }
  if (
    candle === null ||
    typeof candle !== "object" ||
    !isAsset(candle.asset) ||
    !Number.isSafeInteger(candle.t) ||
    typeof candle.close !== "string" ||
    !/^[0-9]{1,20}$/.test(candle.close)
  ) {
    return { action: "hold" };
  }

  const asset = candle.asset;
  const t = candle.t as number;
  if (firstTime === null) firstTime = t;
  const step = Math.round((t - firstTime) / STEP_MS);

  // The first line of a new step proves the previous step is complete, so
  // planning here is equivalent to planning after that step's last line.
  if (step > 0) planAfterStep(step - 1);

  // A pending order fills only at this asset's next-step candle.
  const ownPending = pending.get(asset);
  if (ownPending !== undefined && t >= ownPending.decidedAt + STEP_MS) {
    if (t === ownPending.decidedAt + STEP_MS) {
      held = ownPending.side === "buy" ? asset : null;
    }
    pending.delete(asset);
  }

  closes.get(asset)!.set(t, BigInt(candle.close));

  if (planned !== null && planned.latest < step) planned = null;

  if (held === asset && target !== null && target !== asset) {
    // Buy next step: a same-step buy is rejected while the sell is pending,
    // because the BTC proceeds have not returned to cash yet.
    planned = { asset: target, earliest: step + 1, latest: step + 1 };
    pending.set(asset, { side: "sell", decidedAt: t });
    return { action: "sell", pct: 100 };
  }

  if (
    (held === null || [...pending.values()].some((order) => order.side === "sell")) &&
    ![...pending.values()].some((order) => order.side === "buy") &&
    planned?.asset === asset &&
    planned.earliest <= step &&
    step <= planned.latest
  ) {
    planned = null;
    pending.set(asset, { side: "buy", decidedAt: t });
    return { action: "buy", pct: BUY_PCT };
  }

  return { action: "hold" };
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString("utf8");
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

for await (const line of stdinLines()) {
  const answer = `${JSON.stringify(decide(line))}\n`;
  if (!process.stdout.write(answer)) {
    await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
  }
}
