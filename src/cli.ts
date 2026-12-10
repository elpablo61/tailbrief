/**
 * TailBrief CLI.
 *
 *   npm run cli -- digest            run the full digest (live data) + write the brief
 *   npm run cli -- brief             re-render the brief from the latest digest
 *   npm run cli -- movers            print the top movers from the latest digest
 *   npm run cli -- newpools          print the freshest pools (live)
 *   npm run cli -- token <mint>      live detail for one token: price, pools, OHLCV, concentration
 *   npm run cli -- watch             re-run the digest every N minutes (default 60)
 *
 * Keyless mode needs no API key. Everything is read-only.
 */

import { CoinGeckoClient, type PoolSummary } from "./coingecko.js";
import { SolanaReader } from "./solana.js";
import {
  fmtAge,
  fmtPct,
  fmtPrice,
  fmtUsd,
  concentrationMetrics,
  volatility,
} from "./analytics.js";
import {
  listBriefs,
  loadConfig,
  loadDigest,
  renderBrief,
  runDigest,
  writeBrief,
  BRIEFS_DIR,
} from "./digest.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const cg = new CoinGeckoClient();
const sol = new SolanaReader();
const cfg = loadConfig();

function printMovers(digest: NonNullable<ReturnType<typeof loadDigest>>): void {
  console.log(`\nTailBrief movers — ${digest.generatedAt} (${digest.mode})`);
  console.log("─".repeat(96));
  console.log(
    `${"#"}`.padEnd(4) + `${"Token"}`.padEnd(12) + `${"Price"}`.padEnd(16) +
    `${"24h"}`.padEnd(10) + `${"Volume 24h"}`.padEnd(14) + `${"Liquidity"}`.padEnd(14) +
    `${"Venue"}`.padEnd(14) + "Vol/h",
  );
  for (const m of digest.movers) {
    console.log(
      `${String(m.rank)}`.padEnd(4) +
        `${m.pool.baseSymbol}`.padEnd(12) +
        `${fmtPrice(m.pool.priceUsd)}`.padEnd(16) +
        `${fmtPct(m.pool.priceChange24hPct)}`.padEnd(10) +
        `${fmtUsd(m.pool.volume24hUsd)}`.padEnd(14) +
        `${fmtUsd(m.pool.reserveUsd)}`.padEnd(14) +
        `${m.pool.dex}`.padEnd(14) +
        (m.vol ? `${m.vol.hourlyVolPct.toFixed(2)}%` : "n/a"),
    );
  }
}

function printPools(title: string, pools: PoolSummary[], nowMs: number): void {
  console.log(`\n${title}`);
  console.log("─".repeat(96));
  for (const p of pools) {
    console.log(
      `${p.name.padEnd(24)} ${p.dex.padEnd(14)} ${fmtAge(p.poolCreatedAt, nowMs).padEnd(9)} ` +
        `${fmtPrice(p.priceUsd).padEnd(14)} liq ${fmtUsd(p.reserveUsd).padEnd(10)} ` +
        `vol24 ${fmtUsd(p.volume24hUsd)}`,
    );
  }
}

async function cmdDigest(): Promise<void> {
  console.log(`[tailbrief] mode: ${cg.modeLabel}`);
  const digest = await runDigest({ cg, sol, cfg, onProgress: (m) => console.log(`[tailbrief] ${m}`) });
  const briefPath = writeBrief(digest);
  console.log(`\n[tailbrief] digest saved: data/digest.json`);
  console.log(`[tailbrief] brief written: ${briefPath}`);
  console.log(
    `[tailbrief] market: ${digest.market.gainers} gainers / ${digest.market.losers} losers, ` +
      `median ${fmtPct(digest.market.medianChange24hPct)}, ` +
      `volume ${fmtUsd(digest.market.totalVolume24hUsd)}`,
  );
  console.log(
    `[tailbrief] movers: ${digest.movers.length}, fresh pools: ${digest.freshPools.length}, ` +
      `migration shifts: ${digest.migration.length}${digest.migrationBaseline ? " (baseline run)" : ""}, ` +
      `concentration rows: ${digest.concentration.length}`,
  );
  printMovers(digest);
}

async function cmdBrief(): Promise<void> {
  let digest = loadDigest();
  if (!digest) {
    console.log("[tailbrief] no digest yet — running one now…");
    digest = await runDigest({ cg, sol, cfg, onProgress: (m) => console.log(`[tailbrief] ${m}`) });
  }
  const path = writeBrief(digest);
  console.log(`[tailbrief] brief written: ${path}`);
  console.log(renderBrief(digest).split("\n").slice(0, 12).join("\n"));
}

async function cmdMovers(): Promise<void> {
  const digest = loadDigest();
  if (!digest) {
    console.log("[tailbrief] no digest yet — run `npm run cli -- digest` first.");
    process.exit(1);
  }
  printMovers(digest);
}

async function cmdNewPools(): Promise<void> {
  const pools = await cg.getNewPools(1);
  const nowMs = Date.now();
  const sized = pools.filter((p) => p.reserveUsd >= 5_000).sort((a, b) => b.reserveUsd - a.reserveUsd);
  printPools("Freshest Solana pools (live, CoinGecko Onchain)", sized.slice(0, 10), nowMs);
  console.log(`\n[tailbrief] ${pools.length} new pools fetched, ${sized.length} above the $5,000 reserve floor.`);
}

async function cmdToken(mint: string): Promise<void> {
  console.log(`[tailbrief] live token scan: ${mint}`);
  const snap = await cg.getToken(mint);
  console.log(`\n${snap.name} (${snap.symbol}) — ${fmtPrice(snap.priceUsd)} (${fmtPct(snap.priceChange24hPct)} 24h)`);
  console.log(`FDV ${fmtUsd(snap.fdvUsd)} · market cap ${fmtUsd(snap.marketCapUsd)} · volume 24h ${fmtUsd(snap.volume24hUsd)}`);
  console.log(`Source: ${snap.sourceUrl}`);
  console.log("\nTop pools:");
  for (const p of snap.pools.slice(0, 6)) {
    console.log(
      `  ${p.name.padEnd(24)} ${p.dex.padEnd(14)} ${fmtPrice(p.priceUsd).padEnd(14)} ` +
        `liq ${fmtUsd(p.reserveUsd).padEnd(10)} vol24 ${fmtUsd(p.volume24hUsd)}`,
    );
  }
  const deepest = [...snap.pools].sort((a, b) => b.reserveUsd - a.reserveUsd)[0];
  if (deepest) {
    const candles = await cg.getPoolOhlcv(deepest.address, { timeframe: "hour", limit: 24 });
    const vol = volatility(candles);
    console.log(
      `\nVolatility (deepest pool, ${candles.length} hourly candles): ` +
        `hourly vol ${vol ? vol.hourlyVolPct.toFixed(2) : "n/a"}%, ` +
        `24h range ${vol ? vol.rangePct.toFixed(1) : "n/a"}%, ` +
        `max drawdown ${vol ? vol.maxDrawdownPct.toFixed(1) : "n/a"}%`,
    );
  }
  try {
    const { supplyUi, accounts } = await sol.getLargestAccounts(mint);
    const metrics = concentrationMetrics(accounts.map((a) => a.percent));
    console.log(
      `\nConcentration (Solana RPC, ${accounts.length} largest accounts, supply ${supplyUi?.toLocaleString() ?? "n/a"}):`,
    );
    if (metrics) {
      console.log(
        `  top-1 ${metrics.top1Pct.toFixed(2)}% · top-5 ${metrics.top5Pct.toFixed(2)}% · ` +
          `top-10 ${metrics.top10Pct.toFixed(2)}% · HHI ${metrics.hhi.toFixed(3)} · ` +
          `effective holders ${metrics.effectiveHolders.toFixed(1)} · ${metrics.band}`,
      );
    } else {
      console.log("  no holder data");
    }
  } catch (err) {
    console.log(`\nConcentration: Solana RPC failed (${(err as Error).message})`);
  }
}

async function cmdWatch(): Promise<void> {
  const minutes = Number(process.env.WATCH_INTERVAL_MINUTES ?? cfg.digestIntervalMinutes);
  console.log(`[tailbrief] watch mode — digest every ${minutes} min. Ctrl-C to stop.`);
  for (;;) {
    try {
      const digest = await runDigest({ cg, sol, cfg, onProgress: (m) => console.log(`[tailbrief] ${m}`) });
      const briefPath = writeBrief(digest);
      console.log(`[tailbrief] ${digest.generatedAt} — digest + brief done (${briefPath})`);
    } catch (err) {
      console.error(`[tailbrief] digest failed: ${(err as Error).message} — retrying next cycle`);
    }
    await new Promise((r) => setTimeout(r, minutes * 60_000));
  }
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2);
  switch (cmd) {
    case "digest":
      await cmdDigest();
      break;
    case "brief":
      await cmdBrief();
      break;
    case "movers":
      await cmdMovers();
      break;
    case "newpools":
      await cmdNewPools();
      break;
    case "token":
      if (!arg) {
        console.error("usage: npm run cli -- token <mint>");
        process.exit(1);
      }
      await cmdToken(arg);
      break;
    case "watch":
      await cmdWatch();
      break;
    case undefined:
      console.log("TailBrief CLI — usage:");
      console.log("  npm run cli -- digest | brief | movers | newpools | token <mint> | watch");
      console.log(`  briefs on disk: ${listBriefs().join(", ") || "(none yet)"}`);
      break;
    default:
      console.error(`unknown command: ${cmd}`);
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[tailbrief] fatal: ${(err as Error).message}`);
  process.exit(1);
});
