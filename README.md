# TailBrief — the Solana long-tail market digest

> **Built during the Long Tail — CoinGecko API Hackathon on Solana (Analytics, Data & Media track), 10–15 Dec 2026.**
> One project, one track. All code in this repo was written fresh during the hackathon window.

Solana's long tail moves faster than anyone can read: hundreds of new pools launch every day,
tokens double or halve in hours, and liquidity jumps between venues while nobody is watching.
**TailBrief is the digest for that chaos.** It ingests CoinGecko Onchain data (trending pools,
new pools, hourly OHLCV) plus Solana RPC facts, and produces (a) a **live analytics dashboard**
with ranked tables and charts, and (b) **auto-generated, data-cited market briefs** — a morning
brief covering the biggest movers, the freshest pools, and the liquidity shifts — that are
publishable as media.

It is an **analytics/reporting product**: it explains what happened and why it matters. It does
**not** emit trade signals, it does **not** tell you to buy or sell anything, and it never builds
a swap transaction.

## Demo

Watch the 2:46 demo video — YouTube link TBD (upload pending; video file: `demo/tailbrief-demo.mp4`, 165.9 s, 1280×720) — the live dashboard, a real CLI digest run, liquidity migration, and a generated brief, narrated end to end.

![Live dashboard — biggest movers ranked by mover score, with 24h sparklines](demo/dashboard.png)

![Liquidity migration, fresh-pool volume bars, concentration, and DEX share](demo/migration.png)

![Generated brief — every number cites its source](demo/brief.png)

![Live CLI digest run — verbatim output rendered in a terminal-styled page](demo/cli.png)

> Screenshot note: `demo/cli.png` shows the **verbatim output** of a real `npm run cli -- digest`
> run (10 Dec 2026, 19:17 UTC) — only the terminal presentation is a render; no output was
> edited or fabricated. The other three screenshots are direct captures of the live product.

## Why this is different

Most Solana market tools in this space are **token scanners or trading bots**: rug checks, sniper
alerts, buy/sell signals. TailBrief is deliberately **not** one of those. It answers a different
question: *what actually happened in the long tail today, and where is the money moving?* That is
a reporting problem, not a trading problem — and it is the question the Analytics track asks
("show what the numbers mean, not just the numbers").

It is also clearly different from the author's other Long Tail entry, StockPeg (AI Agents track):
StockPeg watches nine tokenized stocks for price dislocation vs a reference and serves a swap
Blink; TailBrief watches the whole Solana long tail, ranks movers, tracks pool migration and
holder concentration, and writes publishable briefs. No code, data, or concept is shared.

## How CoinGecko API is used (core to the product)

CoinGecko data *drives* every number TailBrief shows — without it there is no ranking, no
fresh-pool table, no migration signal, and no brief. Every number on the dashboard and in every
brief comes from these calls:

| Endpoint | What it provides | Used in |
|---|---|---|
| `GET /onchain/networks/solana/trending_pools` | Trending pools: price, 24h change, volume, reserve, DEX, creation time | `src/coingecko.ts` → `getTrendingPools()` — the mover ranking input |
| `GET /onchain/networks/solana/new_pools` | Newest pools on Solana | `getNewPools()` — freshest-pools table + fresh-volume migration signal |
| `GET /onchain/networks/solana/tokens/{mint}?include=top_pools` | Token reference price, FDV, market cap, top pools | `getToken()` — token detail (`cli token`, `/api/token/:mint`) |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/hour` | Hourly candles for a pool | `getPoolOhlcv()` — volatility + sparklines |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` (demo/pro) or `GET /networks/solana/tokens/multi/{addresses}` (keyless) | Batch prices | `getTokenPrices()` |
| `GET /onchain/search/pools?query=…` | Resolve a symbol/name to a pool + mint | `searchPools()` |

**Modes** (env `COINGECKO_PLAN`, default `keyless`):

- `keyless` — public GeckoTerminal API (`api.geckoterminal.com`), same JSON shapes, no key.
  A judge can run the whole demo with **no API key at all**.
- `demo` — `api.coingecko.com` + `x-cg-demo-api-key` header.
- `pro` — `pro-api.coingecko.com` + `x-cg-pro-api-key` header.

Rate limits are respected: a per-plan pacer (keyless: 3 s between calls), a TTL cache, and
exponential backoff on 429/5xx. A full digest run makes ~8 CoinGecko calls and takes about
50 seconds in keyless mode.

## How Solana is used

- **Read-only RPC** (`@solana/web3.js`, public `api.mainnet-beta.solana.com` by default,
  comma-separated fallback list supported via `SOLANA_RPC_URL`): `getTokenLargestAccounts` +
  `getTokenSupply` for holder-concentration metrics (top-10 share, Herfindahl index, effective
  holder count), and `getParsedAccountInfo` for mint facts. No private keys anywhere; nothing is
  ever signed by the server. RPC calls are paced (2 s apart) and fail fast on 429
  (`disableRetryOnRateLimit`) so a throttled endpoint degrades the digest instead of stalling it.
- **No wallet connection, no transactions, no programs.** TailBrief reads the chain; it never
  asks a user to connect or sign.

## Analytics method

- **Mover score:** `sqrt(|24h %|) × log10(1 + 24h volume $)` — magnitude times real weight, so a
  +500% print on $5k of volume does not outrank a +50% move on $1M. One row per token (deepest
  pool represents it). Pools under **$10,000 reserve** or **$5,000 24h volume** are excluded —
  thin pools print noise. Bands: parabolic ≥ 100% · strong ≥ 25% · moving ≥ 5% · quiet.
- **Liquidity migration (two signals):** (1) snapshot-to-snapshot: per-token reserve share per
  DEX, compared with the previous digest run — shifts ≥ 10pp are flagged with direction;
  (2) cross-sectional: share of each token's 24h volume already running through pools created
  in the last 7 days.
- **Holder concentration:** top-1 / top-5 / top-10 share, Herfindahl-Hirschman Index
  (HHI = Σ share²), effective holders = 1/HHI, from Solana RPC largest accounts against
  on-chain supply. Bands: concentrated (HHI ≥ 0.25 or top-10 ≥ 50%) · moderate · dispersed.
- **Volatility:** hourly log-return standard deviation, 24h range, and max drawdown from the
  last 24 hourly OHLCV candles (top 4 movers only, to stay inside the keyless rate limit).
- **Briefs:** deterministic template rendering of the digest — every number cites its
  GeckoTerminal source link. A brief with an uncited number is a bug.

## Quick start (no key needed)

```bash
npm install
npm test          # 21 unit tests for the analytics math
npm run build     # tsc — must pass
npm run dev       # dashboard at http://localhost:3000
```

Then in another terminal:

```bash
npm run cli -- digest            # full live digest + write today's brief
npm run cli -- movers            # top movers from the latest digest
npm run cli -- newpools          # freshest pools, live
npm run cli -- token <mint>      # live detail: price, pools, OHLCV, concentration
npm run cli -- brief             # re-render the brief from the latest digest
npm run watch                   # digest every 60 min
```

With a CoinGecko key:

```bash
cp .env.example .env   # set COINGECKO_PLAN=demo (or pro) + COINGECKO_API_KEY
```

## Live run (verified 10 Dec 2026, 19:17 UTC, keyless mode)

Real output from `npm run cli -- digest` — no API key, public GeckoTerminal API + public Solana RPC:

- Market: **23 gainers / 17 losers** across 40 trending pools; median 24h move **+0.8%**;
  volume **$69.54M**; liquidity **$36.62M**.
- Top mover: **SC +1206.9%** in 24h on $1.09M volume ($40.1K liquidity, raydium), followed by
  bob +1084.6%, QEPE +878.5%, QNTS +780.6%.
- Fresh pools: 2 above the $5,000 reserve floor (MOVIE / SOL, $15.9K and $13.7K, both 13–14m old).
- Migration: **0 DEX share shifts ≥ 10pp** vs the previous snapshot (19:09 UTC) — liquidity
  stayed where it was. Fresh-pool volume share: QEPE, TWO, SHRINCS, QNTS, bob all at 100%
  (their only pools are days old — they are brand-new tokens).
- Concentration: **0 rows — the public Solana RPC rate-limited `getTokenLargestAccounts`
  (HTTP 429) from the build VM's shared egress IP on both digest runs.** The digest records
  the failure instead of inventing numbers; see "Honest limitations".
- Brief written: `briefs/2026-12-10-morning.md` (also in `briefs/samples/`).

## Project layout

```
src/
  coingecko.ts   CoinGecko client (demo/pro/keyless, pacing, cache, retries)
  solana.ts      Solana RPC reads (mint info, largest accounts, fallback endpoints)
  analytics.ts   mover ranking, migration, concentration, volatility (unit-tested)
  digest.ts      digest pipeline + brief writer (Markdown, fully cited)
  server.ts      Express: dashboard, REST API, brief pages
  cli.ts         digest / brief / movers / newpools / token / watch
  ../public/     dashboard (static HTML + vanilla JS, no build step)
config/digest.json      thresholds (floors, top-N, fresh window, migration threshold)
tests/analytics.test.ts npm test (21 tests)
briefs/samples/         real brief generated from live data
DEMO.md                 ≤3-minute demo video script
demo/                   screenshots (live product) + demo video (not for the repo)
```

## API

| Route | What it does |
|---|---|
| `GET /` | Digest dashboard |
| `GET /api/digest` | Latest digest JSON (background refresh if stale > 15 min) |
| `GET /api/movers` | Top movers from the latest digest |
| `GET /api/token/:mint` | Live token scan: price, pools, OHLCV volatility, concentration |
| `GET /api/briefs` · `GET /api/briefs/:file` | List / read briefs (Markdown) |
| `GET /brief/:file` | One brief rendered as a styled HTML page |
| `GET /api/health` | Mode, RPC, time |

## Name check (10 Dec 2026)

- **PoolDrift** — no live project under this name, but "Drift" is a major Solana perps protocol
  (Drift Protocol / DRIFT token) — rejected to avoid confusion.
- **TailBrief** — no live Solana/CoinGecko project found under this name. Nearest matches are
  unrelated: a `$TAIL` memecoin, "Tillbrief" (a WooCommerce sales-email plugin), "TeamBrief"
  (a sales-analytics tool), and "Long Tail Radar" (a paid agent skill, different name and form).
  Chosen.

## Honest limitations

- **Holder concentration is environment-limited on free public RPCs.** From the build VM's
  shared egress IP, `getTokenLargestAccounts` returns HTTP 429 on `api.mainnet-beta.solana.com`
  and rate-limit errors on `solana-rpc.publicnode.com` (verified 10 Dec 2026, both digest runs
  + direct curl probes). Ankr's public endpoint requires an API key (403), and CoinGecko's
  `/top_holders` is Analyst-plan only (401 in keyless mode). The code, the math, and the 21
  unit tests for concentration are all in place; on a normal network or with `SOLANA_RPC_URL`
  set to a personal endpoint the table populates. Until then the digest and dashboard say so
  plainly instead of showing invented holders.
- **Migration deltas need two runs.** The first digest records the baseline snapshot; shifts
  appear from the second run onwards. Two runs 8 minutes apart showed 0 shifts ≥ 10pp — a real
  result, not a missing feature.
- **Fresh-pool table is thin by design.** Only 2 of 40 new pools cleared the $5,000 reserve
  floor on the verified run — most new pools are dust. Lowering the floor would add rows and
  add noise; the floor stays.
- **Not real-time.** This is a snapshot digest (hourly by default). Prices move between runs;
  the brief is timestamped for exactly that reason.
- **Trending pools are CoinGecko's ranking, not TailBrief's.** The mover ranking re-ranks
  CoinGecko's trending set; a token outside the trending pages never enters the digest.
- **Keyless mode is slow by design** (3 s pacing): a full digest takes ~50 s. A Demo/Pro key
  makes it faster — that is what the key is for.

## License

MIT — see `LICENSE`. Data by CoinGecko API.
