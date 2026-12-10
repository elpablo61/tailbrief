# TailBrief — demo video script (≤ 3 minutes)

Target length: **2:46** (actual: 165.9 s, 1280×720, h264 + AAC narration).
Four segments, each a still of the live product with TTS narration.
The video file is `demo/tailbrief-demo.mp4` — it is NOT committed to the repo; the README
links the YouTube upload instead.

## Shot list

### 0:00–0:40 — The problem + dashboard (demo/dashboard.png)
- **Visual:** Dashboard at `http://localhost:3000` — KPI cards, biggest movers ranked by mover
  score, 24h sparklines.
- **Say:** "Solana's long tail moves fast. Hundreds of new pools launch every day, tokens double
  or halve in hours, and liquidity jumps between venues while nobody is watching. TailBrief is
  a market digest for that chaos. It pulls live data from CoinGecko Onchain, ranks the biggest
  movers, tracks the freshest pools, watches liquidity migrate between exchanges, and measures
  how concentrated each token's holders are — then turns it all into a readable morning brief."

### 0:40–1:24 — Live digest from the CLI (demo/cli.png)
- **Visual:** Verbatim output of a real `npm run cli -- digest` run (10 Dec 2026, 19:17 UTC),
  rendered in a terminal-styled page.
- **Say:** "No API key needed. This is the keyless mode, running against the public GeckoTerminal
  API. One command pulls forty trending pools and forty new pools, ranks ten movers above the
  liquidity floors, and computes hourly volatility from real candles. In this run: twenty-three
  gainers against seventeen losers, a median move of plus zero point eight percent, and almost
  seventy million dollars of volume. The top mover, S C, gained over twelve hundred percent in
  twenty-four hours on about a million dollars of volume."

### 1:24–2:07 — Liquidity migration (demo/migration.png)
- **Visual:** Migration section, fresh-pool volume bars, concentration empty state, DEX share bars.
- **Say:** "The dashboard shows where the money is moving. Liquidity migration compares each
  token's venue split against the previous snapshot — no shift over ten percentage points this
  time, so liquidity stayed where it was. Below that, the fresh-pool bars show how much of each
  token's volume already runs through pools less than seven days old. And the concentration
  table is honest about what it does not know: the public Solana RPC rate-limited the
  largest-accounts call from this network, so the digest records the failure instead of
  inventing numbers."

### 2:07–2:46 — The generated brief + close (demo/brief.png)
- **Visual:** The rendered brief at `/brief/2026-12-10-morning.md` — headline, movers table,
  every number cited.
- **Say:** "Every run writes a brief. Every number cites its source — a brief with an uncited
  number is a bug. It says plainly what it is not: not a trade signal, not a safety check, just
  what happened and why it matters. The brief exports as Markdown, the digest as JSON, and the
  watch mode re-runs the whole pipeline every hour. TailBrief: the Solana long-tail market
  digest — CoinGecko data at its core, Solana reads at the edge."

## How the video was made

- Screenshots: Playwright Chromium headless (`--screenshot`, 1280×720) against the live server
  running the real digest from 10 Dec 2026, 19:17 UTC. `demo/cli.png` is verbatim CLI output
  rendered in a terminal-styled HTML page (noted honestly in the README).
- Narration: `/opt/hatch/bin/tts` (default voice), one MP3 per segment
  (`demo/audio/seg1–4.mp3`, 38.9 / 43.6 / 42.2 / 38.3 s).
- Assembly: ffmpeg — one still + one audio track per segment, concatenated.
  Verified with ffprobe: 165.9 s, 1280×720, h264 + AAC, 3.8 MB.

## Recording checklist

- [x] `npm install` done, `npm test` green (21/21), `npm run build` green before recording.
- [x] Live digest run verified against real CoinGecko Onchain data (10 Dec 2026, 19:17 UTC).
- [x] Dashboard visibly live in the screenshots, not a mockup.
- [x] Attribution "Data by CoinGecko API" visible on the dashboard (footer) in shot 1.
- [x] No API key shown on screen at any point (none is needed).
- [x] Under 3:00 — 165.9 s.
- [ ] YouTube upload (coordinator) — README link is TBD until uploaded.

## Screenshots

`demo/` holds stills from the live server for the submission page (dashboard, migration,
brief, CLI). They are captured from the live product during the demo run — not mockups.
`demo/tailbrief-demo.mp4` is the demo video source; it is not committed to the repo.
