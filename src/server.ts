/**
 * TailBrief server — live analytics dashboard + REST API + briefs.
 *
 * Routes:
 *   GET  /                        → dashboard (static, public/)
 *   GET  /api/digest              → latest digest (background refresh if stale > 15 min)
 *   GET  /api/movers              → top movers from the latest digest
 *   GET  /api/token/:mint         → live token scan (price, pools, OHLCV, concentration)
 *   GET  /api/briefs              → list of briefs
 *   GET  /api/briefs/:file        → one brief (markdown)
 *   GET  /brief/:file             → one brief rendered as a styled HTML page
 *   GET  /api/health              → mode, RPC, time
 *
 * Read-only throughout: CoinGecko reads + Solana RPC reads. No keys are
 * held, nothing is ever signed.
 */

import express, { type Request, type Response } from "express";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { CoinGeckoClient } from "./coingecko.js";
import { SolanaReader } from "./solana.js";
import { concentrationMetrics, volatility } from "./analytics.js";
import {
  BRIEFS_DIR,
  ROOT,
  listBriefs,
  loadDigest,
  runDigest,
  type Digest,
} from "./digest.js";

const PORT = Number(process.env.PORT ?? 3000);
const DIGEST_STALE_MS = 15 * 60_000;

const app = express();
app.use(express.json());
app.use(express.static(join(ROOT, "public")));

const cg = new CoinGeckoClient();
const sol = new SolanaReader();

let refreshRunning = false;

function maybeRefresh(): void {
  const d = loadDigest();
  const stale = !d || Date.now() - Date.parse(d.generatedAt) > DIGEST_STALE_MS;
  if (!stale || refreshRunning) return;
  refreshRunning = true;
  runDigest({ cg, sol })
    .catch((err) => console.error(`[server] background refresh failed: ${(err as Error).message}`))
    .finally(() => {
      refreshRunning = false;
    });
}

app.get("/api/digest", (_req, res) => {
  const digest = loadDigest();
  maybeRefresh();
  if (!digest) {
    res.status(503).json({
      error: "no digest yet — a live run is in progress, retry in a minute",
      refreshing: refreshRunning,
    });
    return;
  }
  res.json({ ...digest, refreshing: refreshRunning });
});

app.get("/api/movers", (_req, res) => {
  const digest = loadDigest();
  maybeRefresh();
  if (!digest) {
    res.status(503).json({ error: "no digest yet" });
    return;
  }
  res.json({ generatedAt: digest.generatedAt, mode: digest.mode, movers: digest.movers });
});

app.get("/api/token/:mint", async (req, res) => {
  const mint = req.params.mint;
  try {
    const snap = await cg.getToken(mint);
    const deepest = [...snap.pools].sort((a, b) => b.reserveUsd - a.reserveUsd)[0];
    let vol = null;
    if (deepest) {
      try {
        const candles = await cg.getPoolOhlcv(deepest.address, { timeframe: "hour", limit: 24 });
        vol = volatility(candles);
      } catch {
        /* OHLCV is best-effort */
      }
    }
    let concentration = null;
    try {
      const { supplyUi, accounts } = await sol.getLargestAccounts(mint);
      const metrics = concentrationMetrics(accounts.map((a) => a.percent));
      if (metrics) concentration = { supplyUi, metrics };
    } catch {
      /* RPC is best-effort */
    }
    res.json({ snapshot: snap, volatility: vol, concentration });
  } catch (err) {
    res.status(502).json({ error: `live scan failed: ${(err as Error).message}` });
  }
});

app.get("/api/briefs", (_req, res) => {
  res.json({ briefs: listBriefs() });
});

function safeBriefFile(file: string): string | null {
  const clean = file.replace(/[^A-Za-z0-9._-]/g, "");
  if (!clean.endsWith(".md")) return null;
  const path = join(BRIEFS_DIR, clean);
  return existsSync(path) ? path : null;
}

app.get("/api/briefs/:file", (req, res) => {
  const path = safeBriefFile(req.params.file);
  if (!path) {
    res.status(404).json({ error: "brief not found" });
    return;
  }
  res.type("text/markdown").send(readFileSync(path, "utf-8"));
});

/** Tiny Markdown → HTML renderer, just enough for briefs (headings, tables, lists, links, bold). */
function mdToHtml(md: string): string {
  const esc = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const inline = (s: string) =>
    esc(s)
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  const lines = md.split("\n");
  const out: string[] = [];
  let inTable = false;
  let inList = false;
  const closeBlocks = () => {
    if (inTable) {
      out.push("</tbody></table>");
      inTable = false;
    }
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("|")) {
      const cells = line
        .split("|")
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-+:?$/.test(c))) continue; // separator row
      if (!inTable) {
        closeBlocks();
        out.push('<table><thead><tr>');
        out.push(cells.map((c) => `<th>${inline(c)}</th>`).join(""));
        out.push("</tr></thead><tbody>");
        inTable = true;
      } else {
        out.push("<tr>" + cells.map((c) => `<td>${inline(c)}</td>`).join("") + "</tr>");
      }
      continue;
    }
    closeBlocks();
    if (line.startsWith("# ")) out.push(`<h1>${inline(line.slice(2))}</h1>`);
    else if (line.startsWith("## ")) out.push(`<h2>${inline(line.slice(3))}</h2>`);
    else if (line.startsWith("### ")) out.push(`<h3>${inline(line.slice(4))}</h3>`);
    else if (line.startsWith("> ")) out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`);
    else if (line.startsWith("- ")) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${inline(line.slice(2))}</li>`);
    } else if (line === "") {
      /* paragraph break */
    } else {
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  closeBlocks();
  return out.join("\n");
}

app.get("/brief/:file", (req, res) => {
  const path = safeBriefFile(req.params.file);
  if (!path) {
    res.status(404).send("brief not found");
    return;
  }
  const md = readFileSync(path, "utf-8");
  const body = mdToHtml(md);
  res.send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>TailBrief — market brief</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:900px;margin:0 auto;padding:32px 20px;color:#1a2233;background:#f7f8fa;line-height:1.55}
h1{font-size:26px;margin:0 0 8px}h2{font-size:20px;margin:28px 0 8px;border-bottom:1px solid #dfe3ea;padding-bottom:6px}
blockquote{border-left:3px solid #5b5bd6;background:#eef0fe;padding:10px 14px;margin:12px 0;color:#333a55}
table{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px;background:#fff}
th,td{border:1px solid #dfe3ea;padding:7px 10px;text-align:left}th{background:#eef0f6}
code{background:#eef0f6;padding:1px 5px;border-radius:4px;font-size:13px}
a{color:#3b3fd6}footer{margin-top:32px;color:#6b7280;font-size:13px;border-top:1px solid #dfe3ea;padding-top:12px}
</style></head><body>${body}
<footer>TailBrief — the Solana long-tail market digest. Data by CoinGecko API. Not financial advice.</footer>
</body></html>`);
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, mode: cg.modeLabel, rpc: sol.rpcUrl, time: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`[server] TailBrief listening on http://localhost:${PORT} — mode: ${cg.modeLabel}`);
  console.log(`[server] Dashboard: http://localhost:${PORT}/`);
});
