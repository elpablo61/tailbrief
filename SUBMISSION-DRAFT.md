# TailBrief — Superteam Earn submission draft

Prepared: 11 Dec 2026 (02:40 WIB). Status: READY FOR GO — repo LIVE https://github.com/elpablo61/tailbrief (commit 049c4814), video LIVE https://www.youtube.com/watch?v=S-s00xk6YFM (Unlisted, 2:46), screenshots live in demo/ (commit d3e6c78). Submit only on sayang's explicit GO.

## Listing

- **Hackathon:** Long Tail — a CoinGecko API Hackathon on Solana (Superteam + CoinGecko)
- **Track:** Analytics, Data & Media
- **Listing URL:** https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data
- **Hackathon page:** https://superteam.fun/earn/hackathon/long-tail
- **Deadline:** 15 Dec 2026, 23:59 UTC = **16 Dec 2026, 06:59 WIB**
- **Results:** 22 Dec 2026
- **Prizes (Analytics track):** 1st $3,000 USDC + 1-year CoinGecko API Lite plan (worth $5,988) · 2nd $2,000 USDC + Lite plan · 3rd $1,250 USDC + Lite plan · 4th/5th 1-year CoinGecko API Analyst plan (worth $1,548, no cash)
- **Track lens (judges):** "is the insight original and accurate, and would people share it?"
- **Judging criteria:** Usefulness · CoinGecko data at work · Execution (works end to end, judge can run it from the README) · Solana integration · Design and demo (clear UX, clear 3-minute story)

## Submission fields (draft text)

### Title
TailBrief — the Solana long-tail market digest

### Description (paste into the form)
Solana's long tail moves faster than anyone can read: hundreds of new pools launch every day,
tokens double or halve in hours, and liquidity jumps between venues while nobody is watching.
TailBrief is the digest for that chaos. It ingests CoinGecko Onchain data (trending pools, new
pools, hourly OHLCV) plus Solana RPC facts, and produces a live analytics dashboard with ranked
tables and charts, and auto-generated, data-cited market briefs — a morning brief covering the
biggest movers, the freshest pools, and the liquidity shifts — publishable as media.

It is an analytics/reporting product: it explains what happened and why it matters. It does not
emit trade signals, it does not tell you to buy or sell anything, and it never builds a swap
transaction. Mover score = sqrt(|24h %|) × log10(1 + 24h volume $), with liquidity floors so
thin pools print noise, not moves. Liquidity migration is tracked two ways: snapshot-to-snapshot
DEX share shifts, and the share of each token's volume already running through fresh pools.
Holder concentration (top-10 share, Herfindahl index, effective holders) comes from Solana RPC
largest accounts.

Built fresh 10 Dec 2026 during the hackathon window. Tests 21/21, build passes, live digest
verified against real CoinGecko Onchain data (10 Dec 2026, 19:17 UTC: 23 gainers / 17 losers,
median +0.8%, $69.54M volume, top mover SC +1206.9%). Runs with no API key at all (keyless
mode); a Demo/Pro CoinGecko key makes it faster. The server never holds keys and never signs
anything.

### How CoinGecko API is used (paste into the form)
CoinGecko data drives every number — without it there is no ranking, no fresh-pool table, no
migration signal, and no brief. Endpoints used: `GET /onchain/networks/solana/trending_pools`
(mover ranking input), `/new_pools` (freshest pools + fresh-volume migration signal),
`/tokens/{mint}?include=top_pools` (token reference price, FDV, top pools),
`/pools/{pool}/ohlcv/hour` (volatility + sparklines),
`/onchain/simple/networks/solana/token_price/{addresses}` (batch prices),
`/search/pools?query=` (symbol resolution). Keyless mode uses the public GeckoTerminal API
with the same JSON shapes. See README section "How CoinGecko API is used (core to the product)".
Attribution "Data by CoinGecko API" is shown in the README and the dashboard footer.

### How Solana is used (paste into the form)
Read-only Solana RPC (`@solana/web3.js`, public mainnet-beta, fallback list supported):
`getTokenLargestAccounts` + `getTokenSupply` for holder-concentration metrics (top-10 share,
Herfindahl index, effective holder count) and `getParsedAccountInfo` for mint facts. No private
keys anywhere; nothing is ever signed. No wallet connection, no transactions, no programs —
TailBrief reads the chain; it never asks a user to connect or sign.

### Links
- **Public GitHub repo:** https://github.com/elpablo61/tailbrief — LIVE, verified 11 Dec ~02:38 WIB (HEAD commit 049c4814, 21 files).
- **Live app / demo link:** the repo (dashboard runs locally at http://localhost:3000; no hosted deployment — link the repo, per listing rules)
- **Demo video (≤ 3 min):** https://www.youtube.com/watch?v=S-s00xk6YFM — 2:46, Unlisted, uploaded 11 Dec 2026 to Pablo Crypto (cryptopablo46@gmail.com). Verified live. The MP4 is NOT committed to the repo; the README links the YouTube video instead.
- **Screenshots (2–4, in README):** ✅ DONE — demo/dashboard.png, demo/migration.png, demo/brief.png, demo/cli.png (1280×720, captured from the live server; cli.png is verbatim CLI output in a terminal-styled render, noted honestly in the README).

### Team X handle
@elzardin — confirmed by sayang 10 Dec ~22:14 WIB (same as StockPeg). (The form asks for the team's names on X.)

## Requirements checklist (from the live listing, "What to submit")

| Requirement | Status |
|---|---|
| Live app/demo link (or repo link for agent/bot) | ✅ DONE — https://github.com/elpablo61/tailbrief |
| Public GitHub repo | ✅ DONE — https://github.com/elpablo61/tailbrief (commit 049c4814) |
| Demo video ≤ 3 min (YouTube / Loom / X, public link) | ✅ DONE — https://www.youtube.com/watch?v=S-s00xk6YFM (2:46, Unlisted) |
| README: setup steps | ✅ in README.md (Quick start) |
| README: .env.example, no real keys | ✅ .env.example present; no .env file; no keys in code |
| README: "How CoinGecko API is used" | ✅ in README.md |
| README: "How Solana is used" | ✅ in README.md |
| README: 2–4 screenshots or GIFs | ✅ DONE — 4 screenshots in demo/, live in README |
| CoinGecko attribution wherever data is shown | ✅ README + dashboard footer ("Data by CoinGecko API") |
| Built during hackathon (1–15 Dec), one project one track | ✅ built 10 Dec, fresh code, Analytics track only; distinct from StockPeg (AI Agents) |

## Verification evidence (all local, 10–11 Dec 2026)

- `npm test`: **21/21 PASS** (mover ranking, migration, concentration, volatility, sparklines, formatters — incl. boundary tests)
- `npm run build` (tsc): **PASS**, `dist/` emitted
- Live digest run 1 (19:09 UTC): 22 gainers / 18 losers, median +0.9%, $69.75M volume — brief `briefs/2026-12-10-morning.md`
- Live digest run 2 (19:17 UTC): 23 gainers / 17 losers, median +0.8%, $69.54M volume, top mover SC +1206.9% — brief overwritten with run-2 data (same file; sample copy in `briefs/samples/`)
- Server: `GET /api/health` OK, keyless mode; dashboard served with real digest data
- Video: ffprobe 165.875 s, 1280×720, h264 + aac, 3,840,200 bytes; frames spot-checked at t=10/50/95/140

## Notes / watch-outs

- **Known limitation to state in the submission if asked:** holder concentration shows 0 rows
  on the build VM because every free public Solana RPC rate-limits `getTokenLargestAccounts`
  from the shared egress IP (HTTP 429, verified on mainnet-beta + publicnode; Ankr needs a key;
  CoinGecko `/top_holders` is Analyst-only). The code + tests are complete and the dashboard
  states the failure honestly. On a judge's normal network (or with a personal RPC URL) the
  table populates. Do NOT hide this — it is documented in the README "Honest limitations".
- **Do NOT commit `demo/tailbrief-demo.mp4` to the repo** (README links YouTube instead).
  `demo/parts/` + `demo/audio/` are build intermediates; they can stay local or be removed
  before push.
- **Analyst key claim (optional, not a submission requirement):** the free CoinGecko Analyst
  key access form closes 12 Dec 23:59 UTC (13 Dec 06:59 WIB). TailBrief was built in keyless
  mode, so the key is not needed — but claiming it would unlock `/top_holders` and faster runs.
- **Eligibility:** never commit API keys; no fabricated results; one project, one track.
  Distinct from StockPeg (different track, different concept, no shared code).
- **Not considered for prizes:** slides/mock-ups/concept video without a working build — the
  demo shows the working product (live dashboard + real CLI run + real brief).
