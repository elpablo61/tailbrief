/**
 * Analytics — the pure math TailBrief stands on. No I/O here, so every
 * function is unit-tested in tests/analytics.test.ts.
 *
 * Four analyses:
 *   1. Mover ranking — biggest 24h moves, weighted by real volume so a
 *      +500% print on $5k of volume does not outrank a +50% move on $1M.
 *   2. Liquidity migration — where a token's liquidity sits across DEXes,
 *      and how much of its volume already runs through fresh pools.
 *   3. Holder concentration — top-holder shares, Herfindahl index and
 *      effective holder count from Solana RPC largest accounts.
 *   4. Volatility — hourly log-return dispersion, 24h range and max
 *      drawdown from pool OHLCV candles.
 */

import type { OhlcvCandle, PoolSummary } from "./coingecko.js";

/* ------------------------------------------------------------------ */
/* Movers                                                              */
/* ------------------------------------------------------------------ */

export interface MoverEntry {
  rank: number;
  pool: PoolSummary;
  /** sqrt(|24h %|) × log10(1 + 24h volume $) — magnitude × real weight. */
  score: number;
  band: "parabolic" | "strong" | "moving" | "quiet";
}

export function moverScore(priceChange24hPct: number | null, volume24hUsd: number): number {
  if (priceChange24hPct === null || !Number.isFinite(priceChange24hPct)) return 0;
  if (!Number.isFinite(volume24hUsd) || volume24hUsd <= 0) return 0;
  return Math.sqrt(Math.abs(priceChange24hPct)) * Math.log10(1 + volume24hUsd);
}

export function moverBand(priceChange24hPct: number | null): MoverEntry["band"] {
  const a = priceChange24hPct === null ? 0 : Math.abs(priceChange24hPct);
  if (a >= 100) return "parabolic";
  if (a >= 25) return "strong";
  if (a >= 5) return "moving";
  return "quiet";
}

export interface RankMoversOpts {
  minReserveUsd: number;
  minVolume24hUsd: number;
  topN: number;
}

/**
 * Rank tokens by mover score. One row per token: when a token has several
 * pools, keep the deepest (highest-reserve) pool as its representative.
 * Pools below the reserve/volume floors are dropped — thin pools print
 * noise, not moves.
 */
export function rankMovers(pools: PoolSummary[], opts: RankMoversOpts): MoverEntry[] {
  const byMint = new Map<string, PoolSummary>();
  for (const p of pools) {
    const cur = byMint.get(p.baseMint);
    if (!cur || p.reserveUsd > cur.reserveUsd) byMint.set(p.baseMint, p);
  }
  const scored = [...byMint.values()]
    .filter(
      (p) =>
        p.priceChange24hPct !== null &&
        p.reserveUsd >= opts.minReserveUsd &&
        p.volume24hUsd >= opts.minVolume24hUsd,
    )
    .map((p) => ({
      pool: p,
      score: moverScore(p.priceChange24hPct, p.volume24hUsd),
      band: moverBand(p.priceChange24hPct),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.topN);
  return scored.map((s, i) => ({ rank: i + 1, ...s }));
}

/* ------------------------------------------------------------------ */
/* Liquidity migration                                                 */
/* ------------------------------------------------------------------ */

export type DexShares = Record<string, number>; // dex → share of reserve, %

export interface TokenDexShares {
  mint: string;
  symbol: string;
  totalReserveUsd: number;
  shares: DexShares;
}

/** Per-token reserve split across DEXes, from a pool list. */
export function dexShareByToken(pools: PoolSummary[]): TokenDexShares[] {
  const byMint = new Map<string, { symbol: string; total: number; byDex: Map<string, number> }>();
  for (const p of pools) {
    let t = byMint.get(p.baseMint);
    if (!t) {
      t = { symbol: p.baseSymbol, total: 0, byDex: new Map() };
      byMint.set(p.baseMint, t);
    }
    t.total += p.reserveUsd;
    t.byDex.set(p.dex, (t.byDex.get(p.dex) ?? 0) + p.reserveUsd);
  }
  return [...byMint.entries()].map(([mint, t]) => ({
    mint,
    symbol: t.symbol,
    totalReserveUsd: t.total,
    shares: Object.fromEntries(
      [...t.byDex.entries()].map(([dex, v]) => [dex, t.total > 0 ? (v / t.total) * 100 : 0]),
    ),
  }));
}

export interface MigrationShift {
  mint: string;
  symbol: string;
  dex: string;
  prevSharePct: number;
  currSharePct: number;
  /** curr − prev, in percentage points. Positive = liquidity moved IN. */
  shiftPp: number;
}

/**
 * Snapshot-to-snapshot migration: for every token present in both
 * snapshots, flag every DEX whose reserve share moved by at least
 * `minShiftPp` percentage points. Identical snapshots → no shifts.
 */
export function migrationDelta(
  prev: TokenDexShares[],
  curr: TokenDexShares[],
  minShiftPp: number,
): MigrationShift[] {
  const prevByMint = new Map(prev.map((t) => [t.mint, t]));
  const out: MigrationShift[] = [];
  for (const c of curr) {
    const p = prevByMint.get(c.mint);
    if (!p) continue;
    const dexes = new Set([...Object.keys(p.shares), ...Object.keys(c.shares)]);
    for (const dex of dexes) {
      const prevShare = p.shares[dex] ?? 0;
      const currShare = c.shares[dex] ?? 0;
      const shiftPp = currShare - prevShare;
      if (Math.abs(shiftPp) >= minShiftPp) {
        out.push({ mint: c.mint, symbol: c.symbol, dex, prevSharePct: prevShare, currSharePct: currShare, shiftPp });
      }
    }
  }
  return out.sort((a, b) => Math.abs(b.shiftPp) - Math.abs(a.shiftPp));
}

export interface FreshVolumeShare {
  mint: string;
  symbol: string;
  freshVolumeUsd: number;
  totalVolumeUsd: number;
  /** % of the token's 24h volume running through pools < windowDays old. */
  freshSharePct: number;
}

/**
 * Cross-sectional migration signal from a single snapshot: how much of
 * each token's 24h volume already runs through pools created inside the
 * fresh window. A high share means liquidity is actively migrating into
 * new venues for that token.
 */
export function freshVolumeShare(
  pools: PoolSummary[],
  nowMs: number,
  windowDays: number,
): FreshVolumeShare[] {
  const windowMs = windowDays * 24 * 3600 * 1000;
  const byMint = new Map<string, { symbol: string; fresh: number; total: number }>();
  for (const p of pools) {
    let t = byMint.get(p.baseMint);
    if (!t) {
      t = { symbol: p.baseSymbol, fresh: 0, total: 0 };
      byMint.set(p.baseMint, t);
    }
    t.total += p.volume24hUsd;
    const created = p.poolCreatedAt ? Date.parse(p.poolCreatedAt) : NaN;
    if (Number.isFinite(created) && nowMs - created <= windowMs) t.fresh += p.volume24hUsd;
  }
  return [...byMint.entries()]
    .map(([mint, t]) => ({
      mint,
      symbol: t.symbol,
      freshVolumeUsd: t.fresh,
      totalVolumeUsd: t.total,
      freshSharePct: t.total > 0 ? (t.fresh / t.total) * 100 : 0,
    }))
    .sort((a, b) => b.freshVolumeUsd - a.freshVolumeUsd);
}

/* ------------------------------------------------------------------ */
/* Holder concentration                                                */
/* ------------------------------------------------------------------ */

export interface ConcentrationMetrics {
  holdersCounted: number;
  top1Pct: number;
  top5Pct: number;
  top10Pct: number;
  /** Herfindahl-Hirschman Index, 0–1. 1 = one holder owns everything. */
  hhi: number;
  /** 1 / HHI — the "effective number of holders". */
  effectiveHolders: number;
  band: "concentrated" | "moderate" | "dispersed";
}

export function concentrationMetrics(
  percents: (number | null)[],
): ConcentrationMetrics | null {
  const shares = percents
    .filter((p): p is number => p !== null && Number.isFinite(p) && p >= 0)
    .sort((a, b) => b - a);
  if (shares.length === 0) return null;
  const top = (n: number) => shares.slice(0, n).reduce((s, v) => s + v, 0);
  const hhi = shares.reduce((s, v) => s + (v / 100) ** 2, 0);
  const top10 = top(10);
  const band: ConcentrationMetrics["band"] =
    hhi >= 0.25 || top10 >= 50 ? "concentrated" : hhi >= 0.1 || top10 >= 25 ? "moderate" : "dispersed";
  return {
    holdersCounted: shares.length,
    top1Pct: top(1),
    top5Pct: top(5),
    top10Pct: top10,
    hhi,
    effectiveHolders: hhi > 0 ? 1 / hhi : shares.length,
    band,
  };
}

/* ------------------------------------------------------------------ */
/* Volatility from OHLCV                                               */
/* ------------------------------------------------------------------ */

export interface VolatilityStats {
  candles: number;
  /** Std-dev of hourly log returns, in percent. 0 for flat prices. */
  hourlyVolPct: number;
  /** (max high − min low) / first open, in percent. */
  rangePct: number;
  /** Worst peak-to-trough fall of hourly closes, in percent. */
  maxDrawdownPct: number;
}

export function volatility(candles: OhlcvCandle[]): VolatilityStats | null {
  if (candles.length === 0) return null;
  const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
  if (closes.length === 0) return null;
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i] / closes[i - 1]));
  let vol = 0;
  if (rets.length >= 2) {
    const mean = rets.reduce((s, v) => s + v, 0) / rets.length;
    const variance = rets.reduce((s, v) => s + (v - mean) ** 2, 0) / (rets.length - 1);
    vol = Math.sqrt(variance) * 100;
  }
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const firstOpen = candles[0].open;
  const rangePct =
    firstOpen > 0 ? ((Math.max(...highs) - Math.min(...lows)) / firstOpen) * 100 : 0;
  let peak = closes[0];
  let maxDd = 0;
  for (const c of closes) {
    if (c > peak) peak = c;
    const dd = ((peak - c) / peak) * 100;
    if (dd > maxDd) maxDd = dd;
  }
  return { candles: candles.length, hourlyVolPct: vol, rangePct, maxDrawdownPct: maxDd };
}

/** SVG polyline points for a sparkline of hourly closes. */
export function sparklinePoints(
  candles: OhlcvCandle[],
  width: number,
  height: number,
): string {
  const closes = candles.map((c) => c.close).filter((v) => Number.isFinite(v) && v > 0);
  if (closes.length === 0) return "";
  const min = Math.min(...closes);
  const max = Math.max(...closes);
  const span = max - min;
  const n = closes.length;
  return closes
    .map((v, i) => {
      const x = n === 1 ? width / 2 : (i / (n - 1)) * width;
      const y = span === 0 ? height / 2 : height - 2 - ((v - min) / span) * (height - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

/* ------------------------------------------------------------------ */
/* Formatting                                                          */
/* ------------------------------------------------------------------ */

export function fmtUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(2)}`;
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  return `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function fmtPrice(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  if (v === 0) return "$0";
  if (v >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (v >= 1) return `$${v.toFixed(4)}`;
  if (v >= 0.01) return `$${v.toFixed(6)}`;
  return `$${v.toPrecision(3)}`;
}

export function fmtAge(iso: string | null, nowMs: number): string {
  if (!iso) return "unknown age";
  const ms = nowMs - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return `${Math.floor(days / 30)}mo ago`;
}
