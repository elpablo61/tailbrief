/**
 * Digest pipeline — turns live CoinGecko Onchain data + Solana RPC reads
 * into one Digest object, and renders that digest as a data-cited market
 * brief (Markdown). Every number in a brief comes from the digest, and
 * every row links to its GeckoTerminal source page.
 *
 * A digest run:
 *   1. trending pools (2 pages) → mover ranking
 *   2. new pools → freshest-pools table + fresh-volume migration signal
 *   3. hourly OHLCV for the top movers' deepest pools → volatility + sparklines
 *   4. previous snapshot (data/snapshots/) → snapshot-to-snapshot DEX migration
 *   5. Solana RPC largest accounts for the top tokens → concentration
 *   6. brief written to briefs/<date>-morning.md, digest to data/digest.json
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { CoinGeckoClient, type PoolSummary } from "./coingecko.js";
import { SolanaReader } from "./solana.js";
import {
  concentrationMetrics,
  dexShareByToken,
  fmtAge,
  fmtPct,
  fmtPrice,
  fmtUsd,
  freshVolumeShare,
  migrationDelta,
  rankMovers,
  sparklinePoints,
  volatility,
  type ConcentrationMetrics,
  type FreshVolumeShare,
  type MigrationShift,
  type MoverEntry,
  type TokenDexShares,
  type VolatilityStats,
} from "./analytics.js";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = join(ROOT, "data");
export const SNAPSHOTS_DIR = join(DATA_DIR, "snapshots");
export const BRIEFS_DIR = join(ROOT, "briefs");
export const DIGEST_FILE = join(DATA_DIR, "digest.json");

export interface DigestConfig {
  minReserveUsd: number;
  minVolume24hUsd: number;
  topMovers: number;
  topFreshPools: number;
  concentrationTop: number;
  freshWindowDays: number;
  migrationMinShiftPp: number;
  ohlcvHours: number;
  digestIntervalMinutes: number;
}

export function loadConfig(): DigestConfig {
  const raw = JSON.parse(readFileSync(join(ROOT, "config", "digest.json"), "utf-8"));
  return {
    minReserveUsd: raw.minReserveUsd ?? 10_000,
    minVolume24hUsd: raw.minVolume24hUsd ?? 5_000,
    topMovers: raw.topMovers ?? 10,
    topFreshPools: raw.topFreshPools ?? 10,
    concentrationTop: raw.concentrationTop ?? 8,
    freshWindowDays: raw.freshWindowDays ?? 7,
    migrationMinShiftPp: raw.migrationMinShiftPp ?? 10,
    ohlcvHours: raw.ohlcvHours ?? 24,
    digestIntervalMinutes: raw.digestIntervalMinutes ?? 60,
  };
}

export interface MoverRow extends MoverEntry {
  sparkline: string;
  vol: VolatilityStats | null;
  deepestPool: string;
}

export interface ConcentrationRow {
  mint: string;
  symbol: string;
  priceUsd: number | null;
  supplyUi: number | null;
  metrics: ConcentrationMetrics;
  sourceUrl: string;
}

export interface DexRow {
  dex: string;
  pools: number;
  volume24hUsd: number;
  reserveUsd: number;
}

export interface Digest {
  generatedAt: string;
  mode: string;
  market: {
    poolsTracked: number;
    totalVolume24hUsd: number;
    totalReserveUsd: number;
    medianChange24hPct: number | null;
    gainers: number;
    losers: number;
  };
  movers: MoverRow[];
  freshPools: PoolSummary[];
  freshVolume: FreshVolumeShare[];
  migration: MigrationShift[];
  migrationBaseline: boolean;
  prevSnapshotAt: string | null;
  concentration: ConcentrationRow[];
  dexShare: DexRow[];
  tokenDexShares: TokenDexShares[];
}

function median(values: number[]): number | null {
  const s = [...values].sort((a, b) => a - b);
  if (s.length === 0) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

export function loadPrevSnapshot(): { at: string; shares: TokenDexShares[] } | null {
  try {
    if (!existsSync(SNAPSHOTS_DIR)) return null;
    const files = readdirSync(SNAPSHOTS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    if (files.length === 0) return null;
    const raw = JSON.parse(readFileSync(join(SNAPSHOTS_DIR, files[files.length - 1]), "utf-8"));
    return { at: raw.generatedAt, shares: raw.tokenDexShares ?? [] };
  } catch {
    return null;
  }
}

export function saveSnapshot(digest: Digest): void {
  mkdirSync(SNAPSHOTS_DIR, { recursive: true });
  const stamp = digest.generatedAt.replace(/[:.]/g, "-");
  writeFileSync(
    join(SNAPSHOTS_DIR, `${stamp}.json`),
    JSON.stringify(
      { generatedAt: digest.generatedAt, tokenDexShares: digest.tokenDexShares },
      null,
      2,
    ),
  );
}

export function saveDigest(digest: Digest): void {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(DIGEST_FILE, JSON.stringify(digest, null, 2));
}

export function loadDigest(): Digest | null {
  try {
    if (!existsSync(DIGEST_FILE)) return null;
    return JSON.parse(readFileSync(DIGEST_FILE, "utf-8"));
  } catch {
    return null;
  }
}

export function listBriefs(): string[] {
  try {
    return readdirSync(BRIEFS_DIR)
      .filter((f) => f.endsWith(".md"))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

/** Full digest run against live data. Slow by design: paced API calls. */
export async function runDigest(opts?: {
  cg?: CoinGeckoClient;
  sol?: SolanaReader;
  cfg?: DigestConfig;
  onProgress?: (msg: string) => void;
}): Promise<Digest> {
  const cg = opts?.cg ?? new CoinGeckoClient();
  const sol = opts?.sol ?? new SolanaReader();
  const cfg = opts?.cfg ?? loadConfig();
  const say = opts?.onProgress ?? (() => {});
  const now = new Date();
  const nowMs = now.getTime();

  say("fetching trending pools (CoinGecko Onchain)…");
  const [trending1, trending2] = [await cg.getTrendingPools(1), await cg.getTrendingPools(2)];
  const trending = [...trending1, ...trending2];
  say(`trending pools: ${trending.length} pools`);

  say("fetching new pools (CoinGecko Onchain)…");
  const [fresh1, fresh2] = [await cg.getNewPools(1), await cg.getNewPools(2)];
  const fresh = [...fresh1, ...fresh2];
  say(`new pools: ${fresh.length} pools`);

  const movers = rankMovers(trending, {
    minReserveUsd: cfg.minReserveUsd,
    minVolume24hUsd: cfg.minVolume24hUsd,
    topN: cfg.topMovers,
  });
  say(`movers ranked: ${movers.length} tokens above the floors`);

  // Volatility + sparklines for the top movers' deepest pools.
  const moverRows: MoverRow[] = [];
  for (const m of movers.slice(0, 4)) {
    let vol: VolatilityStats | null = null;
    let spark = "";
    try {
      const candles = await cg.getPoolOhlcv(m.pool.address, {
        timeframe: "hour",
        limit: cfg.ohlcvHours,
      });
      vol = volatility(candles);
      spark = sparklinePoints(candles, 120, 32);
    } catch (err) {
      say(`ohlcv failed for ${m.pool.baseSymbol}: ${(err as Error).message}`);
    }
    moverRows.push({ ...m, sparkline: spark, vol, deepestPool: m.pool.address });
  }
  for (const m of movers.slice(4)) {
    moverRows.push({ ...m, sparkline: "", vol: null, deepestPool: m.pool.address });
  }

  const freshPools = [...fresh]
    .filter((p) => p.reserveUsd >= 5_000)
    .sort((a, b) => b.reserveUsd - a.reserveUsd)
    .slice(0, cfg.topFreshPools);

  const allPools = [...trending, ...fresh];
  const tokenDexShares = dexShareByToken(allPools);
  const freshVolume = freshVolumeShare(allPools, nowMs, cfg.freshWindowDays).filter(
    (f) => f.freshVolumeUsd > 0,
  );

  const prev = loadPrevSnapshot();
  const migration = prev
    ? migrationDelta(prev.shares, tokenDexShares, cfg.migrationMinShiftPp)
    : [];

  // Concentration: Solana RPC largest accounts for the top tokens by volume.
  // Paced: the public RPC rate-limits getTokenLargestAccounts hard on a
  // shared egress IP, so one token at a time with a 2 s gap, best-effort.
  const concentration: ConcentrationRow[] = [];
  const byVolume = [...trending]
    .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
    .filter((p, i, arr) => arr.findIndex((q) => q.baseMint === p.baseMint) === i)
    .slice(0, cfg.concentrationTop);
  for (const p of byVolume) {
    try {
      const { supplyUi, accounts } = await sol.getLargestAccounts(p.baseMint);
      const metrics = concentrationMetrics(accounts.map((a) => a.percent));
      if (metrics) {
        concentration.push({
          mint: p.baseMint,
          symbol: p.baseSymbol,
          priceUsd: p.priceUsd,
          supplyUi,
          metrics,
          sourceUrl: `https://www.geckoterminal.com/solana/tokens/${p.baseMint}`,
        });
      }
    } catch (err) {
      say(`concentration failed for ${p.baseSymbol}: ${(err as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  concentration.sort((a, b) => b.metrics.top10Pct - a.metrics.top10Pct);

  // DEX share across trending pools.
  const dexMap = new Map<string, DexRow>();
  for (const p of trending) {
    const row = dexMap.get(p.dex) ?? { dex: p.dex, pools: 0, volume24hUsd: 0, reserveUsd: 0 };
    row.pools += 1;
    row.volume24hUsd += p.volume24hUsd;
    row.reserveUsd += p.reserveUsd;
    dexMap.set(p.dex, row);
  }
  const dexShare = [...dexMap.values()].sort((a, b) => b.volume24hUsd - a.volume24hUsd);

  const changes = trending
    .map((p) => p.priceChange24hPct)
    .filter((v): v is number => v !== null);
  const digest: Digest = {
    generatedAt: now.toISOString(),
    mode: cg.modeLabel,
    market: {
      poolsTracked: trending.length,
      totalVolume24hUsd: trending.reduce((s, p) => s + p.volume24hUsd, 0),
      totalReserveUsd: trending.reduce((s, p) => s + p.reserveUsd, 0),
      medianChange24hPct: median(changes),
      gainers: changes.filter((v) => v > 0).length,
      losers: changes.filter((v) => v < 0).length,
    },
    movers: moverRows,
    freshPools,
    freshVolume: freshVolume.slice(0, 10),
    migration,
    migrationBaseline: prev === null,
    prevSnapshotAt: prev?.at ?? null,
    concentration,
    dexShare,
    tokenDexShares,
  };
  saveDigest(digest);
  saveSnapshot(digest);
  return digest;
}

/* ------------------------------------------------------------------ */
/* Brief writer                                                        */
/* ------------------------------------------------------------------ */

export function briefFilename(d: Date): string {
  return `${d.toISOString().slice(0, 10)}-morning.md`;
}

/** Render a digest as a data-cited market brief (Markdown). */
export function renderBrief(digest: Digest): string {
  const nowMs = Date.parse(digest.generatedAt);
  const date = digest.generatedAt.slice(0, 10);
  const time = digest.generatedAt.slice(11, 16);
  const top = digest.movers[0];
  const lines: string[] = [];
  lines.push(`# TailBrief — Solana long-tail digest, ${date} ${time} UTC`);
  lines.push("");
  lines.push(
    `> Auto-generated from live CoinGecko Onchain data + Solana RPC reads. ` +
      `Every number below cites its source. This brief explains what happened — it is not a trade signal.`,
  );
  lines.push("");
  lines.push("## Headline");
  lines.push("");
  if (top) {
    lines.push(
      `- **Biggest mover:** [${top.pool.baseSymbol}](${top.pool.url}) ` +
        `${fmtPct(top.pool.priceChange24hPct)} in 24h on ${fmtUsd(top.pool.volume24hUsd)} volume, ` +
        `${fmtUsd(top.pool.reserveUsd)} liquidity on ${top.pool.dex}.`,
    );
  }
  lines.push(
    `- **Market breadth:** ${digest.market.gainers} gainers vs ${digest.market.losers} losers ` +
      `across ${digest.market.poolsTracked} trending pools; median 24h move ` +
      `${fmtPct(digest.market.medianChange24hPct)}.`,
  );
  lines.push(
    `- **Volume:** ${fmtUsd(digest.market.totalVolume24hUsd)} traded in 24h across trending pools; ` +
      `${fmtUsd(digest.market.totalReserveUsd)} total liquidity.`,
  );
  if (digest.freshPools[0]) {
    const f = digest.freshPools[0];
    lines.push(
      `- **Freshest pool with real size:** [${f.name}](${f.url}) on ${f.dex}, created ` +
        `${fmtAge(f.poolCreatedAt, nowMs)}, ${fmtUsd(f.reserveUsd)} liquidity.`,
    );
  }
  lines.push("");
  lines.push("## Biggest movers");
  lines.push("");
  lines.push("| # | Token | Price | 24h | Volume 24h | Liquidity | Venue |");
  lines.push("|---|---|---|---|---|---|---|");
  for (const m of digest.movers) {
    lines.push(
      `| ${m.rank} | [${m.pool.baseSymbol}](${m.pool.url}) | ${fmtPrice(m.pool.priceUsd)} | ` +
        `${fmtPct(m.pool.priceChange24hPct)} | ${fmtUsd(m.pool.volume24hUsd)} | ` +
        `${fmtUsd(m.pool.reserveUsd)} | ${m.pool.dex} |`,
    );
  }
  lines.push("");
  lines.push(
    `Mover score = sqrt(|24h %|) × log10(1 + 24h volume $). Pools under ` +
      `${fmtUsd(loadConfig().minReserveUsd)} reserve or ${fmtUsd(loadConfig().minVolume24hUsd)} ` +
      `24h volume are excluded — thin pools print noise, not moves.`,
  );
  lines.push("");
  lines.push("## Freshest pools");
  lines.push("");
  lines.push("| Pool | DEX | Created | Price | Liquidity | Volume 24h |");
  lines.push("|---|---|---|---|---|---|");
  for (const p of digest.freshPools) {
    lines.push(
      `| [${p.name}](${p.url}) | ${p.dex} | ${fmtAge(p.poolCreatedAt, nowMs)} | ` +
        `${fmtPrice(p.priceUsd)} | ${fmtUsd(p.reserveUsd)} | ${fmtUsd(p.volume24hUsd)} |`,
    );
  }
  lines.push("");
  lines.push("## Liquidity migration");
  lines.push("");
  if (digest.migrationBaseline) {
    lines.push(
      "No previous snapshot exists yet — this run recorded the baseline. " +
        "Migration deltas (DEX share shifts ≥ 10pp) appear from the next digest run onwards.",
    );
  } else if (digest.migration.length === 0) {
    lines.push(
      `No DEX share shift ≥ 10pp since the previous snapshot ` +
        `(${digest.prevSnapshotAt ?? "unknown"}). Liquidity stayed where it was.`,
    );
  } else {
    lines.push("| Token | DEX | Previous share | Current share | Shift |");
    lines.push("|---|---|---|---|---|");
    for (const m of digest.migration) {
      lines.push(
        `| ${m.symbol} | ${m.dex} | ${m.prevSharePct.toFixed(1)}% | ` +
          `${m.currSharePct.toFixed(1)}% | ${m.shiftPp >= 0 ? "+" : ""}${m.shiftPp.toFixed(1)}pp |`,
      );
    }
  }
  lines.push("");
  lines.push("Volume already running through fresh (< 7d) pools, by token:");
  lines.push("");
  if (digest.freshVolume.length === 0) {
    lines.push("None of the tracked tokens routes material volume through fresh pools right now.");
  } else {
    lines.push("| Token | Fresh-pool volume 24h | Share of token volume |");
    lines.push("|---|---|---|");
    for (const f of digest.freshVolume.slice(0, 5)) {
      lines.push(`| ${f.symbol} | ${fmtUsd(f.freshVolumeUsd)} | ${f.freshSharePct.toFixed(1)}% |`);
    }
  }
  lines.push("");
  lines.push("## Holder concentration (Solana RPC)");
  lines.push("");
  if (digest.concentration.length === 0) {
    lines.push("No concentration data — Solana RPC reads failed on this run.");
  } else {
    lines.push("| Token | Top 10 share | HHI | Effective holders | Read |");
    lines.push("|---|---|---|---|---|");
    for (const c of digest.concentration) {
      lines.push(
        `| [${c.symbol}](${c.sourceUrl}) | ${c.metrics.top10Pct.toFixed(1)}% | ` +
          `${c.metrics.hhi.toFixed(3)} | ${c.metrics.effectiveHolders.toFixed(1)} | ${c.metrics.band} |`,
      );
    }
    lines.push("");
    lines.push(
      "Top-10 share and HHI come from Solana RPC `getTokenLargestAccounts` against " +
        "on-chain supply. High concentration means a few wallets can move the price — " +
        "it is a fact about distribution, not a safety verdict.",
    );
  }
  lines.push("");
  lines.push("## Where the volume sits");
  lines.push("");
  lines.push("| DEX | Pools | Volume 24h | Liquidity |");
  lines.push("|---|---|---|---|");
  for (const d of digest.dexShare.slice(0, 8)) {
    lines.push(`| ${d.dex} | ${d.pools} | ${fmtUsd(d.volume24hUsd)} | ${fmtUsd(d.reserveUsd)} |`);
  }
  lines.push("");
  lines.push("## Method & sources");
  lines.push("");
  lines.push(
    `- Movers: CoinGecko Onchain \`GET /networks/solana/trending_pools\` (2 pages), ` +
      `ranked by the mover score above.`,
  );
  lines.push(
    `- Fresh pools: CoinGecko Onchain \`GET /networks/solana/new_pools\`, ` +
      `filtered to ≥ $5,000 reserve.`,
  );
  lines.push(
    `- Volatility & sparklines: \`GET /networks/solana/pools/{pool}/ohlcv/hour\`, last 24 hourly candles.`,
  );
  lines.push(
    `- Concentration: Solana RPC \`getTokenLargestAccounts\` + \`getTokenSupply\` (public mainnet-beta RPC).`,
  );
  lines.push(`- Generated at ${digest.generatedAt} in ${digest.mode} mode.`);
  lines.push(`- Data by CoinGecko API.`);
  lines.push("");
  lines.push("## What this is not");
  lines.push("");
  lines.push(
    "- Not a trade signal, not a buy/sell recommendation, not financial advice. " +
      "TailBrief reports what the data shows; it never tells you to trade.",
  );
  lines.push("- Not a safety check: nothing here says whether a token is safe to hold.");
  lines.push("- Not real-time: this is a snapshot digest. Prices move between runs.");
  lines.push("");
  return lines.join("\n");
}

export function writeBrief(digest: Digest): string {
  mkdirSync(BRIEFS_DIR, { recursive: true });
  const file = briefFilename(new Date(digest.generatedAt));
  const path = join(BRIEFS_DIR, file);
  writeFileSync(path, renderBrief(digest));
  return path;
}
