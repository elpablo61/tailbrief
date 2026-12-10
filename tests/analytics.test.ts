/**
 * Unit tests for the analytics engine — the math TailBrief stands on.
 * Run: npm test   (tsx --test, node:test runner, no extra framework)
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  concentrationMetrics,
  dexShareByToken,
  fmtAge,
  fmtPct,
  fmtPrice,
  fmtUsd,
  freshVolumeShare,
  migrationDelta,
  moverBand,
  moverScore,
  rankMovers,
  sparklinePoints,
  volatility,
} from "../src/analytics.js";
import type { OhlcvCandle, PoolSummary } from "../src/coingecko.js";

function pool(over: Partial<PoolSummary> & { address: string }): PoolSummary {
  return {
    name: "TEST / SOL",
    dex: "raydium",
    baseMint: "Mint111111111111111111111111111111111111111",
    baseSymbol: "TEST",
    baseName: "Test Token",
    priceUsd: 1,
    reserveUsd: 100_000,
    volume24hUsd: 50_000,
    priceChange24hPct: 10,
    priceChange1hPct: 1,
    txns24h: 100,
    buys24h: 60,
    sells24h: 40,
    poolCreatedAt: "2026-12-01T00:00:00Z",
    fdvUsd: 1_000_000,
    marketCapUsd: 900_000,
    url: "https://example.invalid",
    ...over,
  };
}

function candle(close: number, over?: Partial<OhlcvCandle>): OhlcvCandle {
  return {
    timestamp: 0,
    open: close,
    high: close,
    low: close,
    close,
    volumeUsd: 1000,
    ...over,
  };
}

/* ---------------- moverScore / moverBand ---------------- */

test("moverScore: magnitude × real weight", () => {
  // Same % move, bigger volume scores higher.
  assert.ok(moverScore(50, 1_000_000) > moverScore(50, 5_000));
  // Same volume, bigger move scores higher.
  assert.ok(moverScore(500, 50_000) > moverScore(50, 50_000));
  // sqrt() weighting: a 100× bigger % move does NOT score 100× higher.
  assert.ok(moverScore(500, 50_000) < moverScore(5, 50_000) * 100);
});

test("moverScore: null change or no volume scores zero", () => {
  assert.equal(moverScore(null, 1_000_000), 0);
  assert.equal(moverScore(50, 0), 0);
  assert.equal(moverScore(-50, 1_000_000), moverScore(50, 1_000_000)); // |pct|
});

test("moverBand: boundaries", () => {
  assert.equal(moverBand(100), "parabolic");
  assert.equal(moverBand(99.9), "strong");
  assert.equal(moverBand(25), "strong");
  assert.equal(moverBand(24.9), "moving");
  assert.equal(moverBand(5), "moving");
  assert.equal(moverBand(4.9), "quiet");
  assert.equal(moverBand(-150), "parabolic");
  assert.equal(moverBand(null), "quiet");
});

/* ---------------- rankMovers ---------------- */

test("rankMovers: one row per token, deepest pool wins", () => {
  const thin = pool({ address: "thin", baseMint: "M1", reserveUsd: 20_000, volume24hUsd: 30_000, priceChange24hPct: 200 });
  const deep = pool({ address: "deep", baseMint: "M1", reserveUsd: 500_000, volume24hUsd: 30_000, priceChange24hPct: 200 });
  const rows = rankMovers([thin, deep], { minReserveUsd: 10_000, minVolume24hUsd: 5_000, topN: 10 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pool.address, "deep");
});

test("rankMovers: floor boundaries are inclusive", () => {
  const atFloor = pool({ address: "a", baseMint: "M1", reserveUsd: 10_000, volume24hUsd: 5_000, priceChange24hPct: 10 });
  const belowReserve = pool({ address: "b", baseMint: "M2", reserveUsd: 9_999, volume24hUsd: 5_000, priceChange24hPct: 10 });
  const belowVolume = pool({ address: "c", baseMint: "M3", reserveUsd: 10_000, volume24hUsd: 4_999, priceChange24hPct: 10 });
  const noChange = pool({ address: "d", baseMint: "M4", reserveUsd: 10_000, volume24hUsd: 5_000, priceChange24hPct: null });
  const rows = rankMovers([atFloor, belowReserve, belowVolume, noChange], { minReserveUsd: 10_000, minVolume24hUsd: 5_000, topN: 10 });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].pool.address, "a");
});

test("rankMovers: sorted by score, topN respected, ranks assigned", () => {
  const mk = (mint: string, pct: number, vol: number) =>
    pool({ address: mint, baseMint: mint, priceChange24hPct: pct, volume24hUsd: vol });
  const rows = rankMovers(
    [mk("M1", 10, 10_000), mk("M2", 80, 500_000), mk("M3", 30, 100_000)],
    { minReserveUsd: 10_000, minVolume24hUsd: 5_000, topN: 2 },
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rank, 1);
  assert.equal(rows[1].rank, 2);
  assert.ok(rows[0].score >= rows[1].score);
});

/* ---------------- dexShareByToken / migrationDelta ---------------- */

test("dexShareByToken: shares sum to 100", () => {
  const rows = dexShareByToken([
    pool({ address: "a", baseMint: "M1", dex: "raydium", reserveUsd: 75_000 }),
    pool({ address: "b", baseMint: "M1", dex: "meteora", reserveUsd: 25_000 }),
    pool({ address: "c", baseMint: "M2", dex: "raydium", reserveUsd: 10_000 }),
  ]);
  const m1 = rows.find((r) => r.mint === "M1")!;
  assert.equal(m1.shares["raydium"], 75);
  assert.equal(m1.shares["meteora"], 25);
  const m2 = rows.find((r) => r.mint === "M2")!;
  assert.equal(m2.shares["raydium"], 100);
  assert.equal(m2.totalReserveUsd, 10_000);
});

test("migrationDelta: identical snapshots → no shifts", () => {
  const snap = dexShareByToken([
    pool({ address: "a", baseMint: "M1", dex: "raydium", reserveUsd: 60_000 }),
    pool({ address: "b", baseMint: "M1", dex: "meteora", reserveUsd: 40_000 }),
  ]);
  assert.deepEqual(migrationDelta(snap, snap, 10), []);
});

test("migrationDelta: flags shifts at/above threshold, signs direction", () => {
  const prev = [{ mint: "M1", symbol: "T", totalReserveUsd: 100_000, shares: { raydium: 80, meteora: 20 } }];
  const curr = [{ mint: "M1", symbol: "T", totalReserveUsd: 100_000, shares: { raydium: 60, meteora: 40 } }];
  const shifts = migrationDelta(prev, curr, 10);
  assert.equal(shifts.length, 2);
  const ray = shifts.find((s) => s.dex === "raydium")!;
  assert.equal(ray.shiftPp, -20); // liquidity moved OUT of raydium
  const met = shifts.find((s) => s.dex === "meteora")!;
  assert.equal(met.shiftPp, 20); // …and INTO meteora

  // Exactly at the threshold counts; just below does not.
  const curr2 = [{ mint: "M1", symbol: "T", totalReserveUsd: 100_000, shares: { raydium: 70, meteora: 30 } }];
  assert.equal(migrationDelta(prev, curr2, 10).length, 2);
  assert.equal(migrationDelta(prev, curr2, 10.01).length, 0);
});

test("migrationDelta: token missing from previous snapshot is skipped", () => {
  const prev = [{ mint: "M1", symbol: "T", totalReserveUsd: 100_000, shares: { raydium: 100 } }];
  const curr = [
    { mint: "M1", symbol: "T", totalReserveUsd: 100_000, shares: { raydium: 50, meteora: 50 } },
    { mint: "M9", symbol: "NEW", totalReserveUsd: 100_000, shares: { raydium: 100 } },
  ];
  const shifts = migrationDelta(prev, curr, 10);
  assert.equal(shifts.length, 2); // only M1's two DEX moves
  assert.ok(shifts.every((s) => s.mint === "M1"));
});

/* ---------------- freshVolumeShare ---------------- */

test("freshVolumeShare: only pools inside the window count as fresh", () => {
  const now = Date.parse("2026-12-11T00:00:00Z");
  const rows = freshVolumeShare(
    [
      pool({ address: "a", baseMint: "M1", poolCreatedAt: "2026-12-10T00:00:00Z", volume24hUsd: 30_000 }),
      pool({ address: "b", baseMint: "M1", poolCreatedAt: "2026-11-01T00:00:00Z", volume24hUsd: 70_000 }),
      pool({ address: "c", baseMint: "M2", poolCreatedAt: null, volume24hUsd: 50_000 }),
    ],
    now,
    7,
  );
  const m1 = rows.find((r) => r.mint === "M1")!;
  assert.equal(m1.freshVolumeUsd, 30_000);
  assert.equal(m1.totalVolumeUsd, 100_000);
  assert.equal(m1.freshSharePct, 30);
  const m2 = rows.find((r) => r.mint === "M2")!;
  assert.equal(m2.freshSharePct, 0); // unknown creation date is never "fresh"
});

/* ---------------- concentrationMetrics ---------------- */

test("concentrationMetrics: one holder owns everything", () => {
  const m = concentrationMetrics([100])!;
  assert.equal(m.hhi, 1);
  assert.equal(m.effectiveHolders, 1);
  assert.equal(m.top1Pct, 100);
  assert.equal(m.top10Pct, 100);
  assert.equal(m.band, "concentrated");
});

test("concentrationMetrics: equal split across 10 holders", () => {
  const m = concentrationMetrics(Array(10).fill(10))!;
  assert.ok(Math.abs(m.hhi - 0.1) < 1e-9);
  assert.ok(Math.abs(m.effectiveHolders - 10) < 1e-9);
  assert.equal(m.top10Pct, 100);
  // Ten holders own everything → concentrated by the top-10 rule, even
  // though the split among them is equal.
  assert.equal(m.band, "concentrated");
});

test("concentrationMetrics: spread-out top holders read moderate", () => {
  const m = concentrationMetrics([8, 7, 6, 5, 4, 3, 2, 1, 1, 1, 0.5, 0.5])!;
  assert.equal(m.top10Pct, 38);
  assert.ok(m.hhi < 0.1);
  assert.equal(m.band, "moderate");
});

test("concentrationMetrics: dispersed holders", () => {
  const m = concentrationMetrics([2, 2, 1.5, 1, 1, 0.5, 0.5, 0.5, 0.5, 0.5])!;
  assert.equal(m.top1Pct, 2);
  assert.equal(m.top10Pct, 10);
  assert.ok(m.hhi < 0.01);
  assert.equal(m.band, "dispersed");
  assert.ok(m.effectiveHolders > 100);
});

test("concentrationMetrics: empty / all-null → null; nulls ignored", () => {
  assert.equal(concentrationMetrics([]), null);
  assert.equal(concentrationMetrics([null, null]), null);
  const m = concentrationMetrics([50, null, 25])!;
  assert.equal(m.top1Pct, 50);
  assert.equal(m.holdersCounted, 2);
});

/* ---------------- volatility ---------------- */

test("volatility: empty → null; flat prices → zero", () => {
  assert.equal(volatility([]), null);
  const flat = volatility([candle(100), candle(100), candle(100)])!;
  assert.equal(flat.hourlyVolPct, 0);
  assert.equal(flat.rangePct, 0);
  assert.equal(flat.maxDrawdownPct, 0);
  assert.equal(flat.candles, 3);
});

test("volatility: range and drawdown on a known series", () => {
  const v = volatility([
    candle(100, { high: 100, low: 100 }),
    candle(110, { high: 112, low: 100 }),
    candle(99, { high: 110, low: 95 }),
  ])!;
  // Range: (112 − 95) / 100 = 17%.
  assert.equal(v.rangePct, 17);
  // Drawdown: peak 110 → trough 99 = 10%.
  assert.equal(v.maxDrawdownPct, 10);
  // Log returns exist → positive volatility.
  assert.ok(v.hourlyVolPct > 0);
});

test("volatility: single candle → zero vol, zero drawdown", () => {
  const v = volatility([candle(50, { high: 55, low: 45 })])!;
  assert.equal(v.hourlyVolPct, 0);
  assert.equal(v.maxDrawdownPct, 0);
  assert.equal(v.rangePct, 20); // (55 − 45) / 50
});

/* ---------------- sparkline ---------------- */

test("sparklinePoints: empty → empty; flat → mid-height; endpoints map to edges", () => {
  assert.equal(sparklinePoints([], 120, 32), "");
  const flat = sparklinePoints([candle(5), candle(5)], 120, 32);
  assert.equal(flat, "0.0,16.0 120.0,16.0");
  const rising = sparklinePoints([candle(1), candle(2)], 120, 32);
  const [p0, p1] = rising.split(" ");
  assert.ok(p0.startsWith("0.0,"));
  assert.ok(p1.startsWith("120.0,"));
  assert.ok(Number(p0.split(",")[1]) > Number(p1.split(",")[1])); // higher price = higher on chart
});

/* ---------------- formatters ---------------- */

test("formatters: usd / pct / price / age", () => {
  assert.equal(fmtUsd(1_500_000), "$1.50M");
  assert.equal(fmtUsd(2_500), "$2.5K");
  assert.equal(fmtUsd(42), "$42.00");
  assert.equal(fmtUsd(null), "n/a");
  assert.equal(fmtUsd(1_200_000_000), "$1.20B");
  assert.equal(fmtPct(12.34), "+12.3%");
  assert.equal(fmtPct(-0.04), "-0.0%");
  assert.equal(fmtPct(null), "n/a");
  assert.equal(fmtPrice(1234.567), "$1,234.57");
  assert.equal(fmtPrice(0.00001234), "$0.0000123");
  assert.equal(fmtPrice(null), "n/a");
  const now = Date.parse("2026-12-11T12:00:00Z");
  assert.equal(fmtAge("2026-12-11T11:30:00Z", now), "30m ago");
  assert.equal(fmtAge("2026-12-10T12:00:00Z", now), "1d ago");
  assert.equal(fmtAge(null, now), "unknown age");
});
