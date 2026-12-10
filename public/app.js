/* TailBrief dashboard — fetches /api/digest and renders every section.
 * No build step, no framework. Numbers are formatted the same way as the
 * CLI and the briefs (see src/analytics.ts formatters). */

function fmtUsd(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  const a = Math.abs(v);
  if (a >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `$${(v / 1e3).toFixed(1)}K`;
  return `$${v.toFixed(2)}`;
}
function fmtPct(v, d = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  return `${v >= 0 ? "+" : ""}${v.toFixed(d)}%`;
}
function fmtPrice(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  if (v === 0) return "$0";
  if (v >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (v >= 1) return `$${v.toFixed(4)}`;
  if (v >= 0.01) return `$${v.toFixed(6)}`;
  return `$${v.toPrecision(3)}`;
}
function fmtAge(iso) {
  if (!iso) return "unknown";
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "just now";
  const mins = Math.floor(ms / 60000);
  if (mins < 60) return `${mins}m ago`;
  const h = Math.floor(mins / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : `${Math.floor(d / 30)}mo ago`;
}
function pctClass(v) {
  return v === null ? "" : v >= 0 ? "pos" : "neg";
}
function sparkSvg(points, up) {
  if (!points) return '<span class="muted">—</span>';
  const color = up ? "#0a7d2c" : "#c81e1e";
  return `<svg class="spark" width="120" height="32" viewBox="0 0 120 32"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="1.5"/></svg>`;
}

async function load() {
  const res = await fetch("/api/digest");
  if (!res.ok) {
    document.getElementById("generatedAt").textContent =
      "No digest yet — a live run is in progress. Refresh in a minute.";
    return;
  }
  const d = await res.json();
  document.getElementById("generatedAt").textContent =
    `Digest generated ${new Date(d.generatedAt).toLocaleString()} (UTC ${d.generatedAt.slice(11, 16)})`;
  document.getElementById("mode").textContent = d.mode;
  document.getElementById("kpiVolume").textContent = fmtUsd(d.market.totalVolume24hUsd);
  document.getElementById("kpiReserve").textContent = fmtUsd(d.market.totalReserveUsd);
  document.getElementById("kpiBreadth").textContent = `${d.market.gainers} / ${d.market.losers}`;
  document.getElementById("kpiMedian").textContent = fmtPct(d.market.medianChange24hPct);

  // Movers
  document.querySelector("#moversTable tbody").innerHTML = d.movers
    .map(
      (m) => `<tr>
        <td>${m.rank}</td>
        <td><a href="${m.pool.url}" target="_blank" rel="noopener"><strong>${m.pool.baseSymbol}</strong></a>
            <span class="badge ${m.band}">${m.band}</span><br><span class="muted">${m.pool.baseName}</span></td>
        <td>${fmtPrice(m.pool.priceUsd)}</td>
        <td class="${pctClass(m.pool.priceChange24hPct)}">${fmtPct(m.pool.priceChange24hPct)}</td>
        <td>${fmtUsd(m.pool.volume24hUsd)}</td>
        <td>${fmtUsd(m.pool.reserveUsd)}</td>
        <td>${m.pool.dex}</td>
        <td>${sparkSvg(m.sparkline, (m.pool.priceChange24hPct ?? 0) >= 0)}</td>
        <td>${m.vol ? m.vol.hourlyVolPct.toFixed(2) + "%" : "—"}</td>
      </tr>`,
    )
    .join("");

  // Fresh pools
  document.querySelector("#freshTable tbody").innerHTML = d.freshPools
    .map(
      (p) => `<tr>
        <td><a href="${p.url}" target="_blank" rel="noopener"><strong>${p.name}</strong></a></td>
        <td>${p.dex}</td><td>${fmtAge(p.poolCreatedAt)}</td>
        <td>${fmtPrice(p.priceUsd)}</td><td>${fmtUsd(p.reserveUsd)}</td><td>${fmtUsd(p.volume24hUsd)}</td>
      </tr>`,
    )
    .join("");

  // Migration
  const mig = document.getElementById("migrationBody");
  if (d.migrationBaseline) {
    mig.innerHTML =
      "<p>This run recorded the baseline snapshot. DEX share shifts (≥ 10pp) will appear here from the next digest run onwards.</p>";
  } else if (d.migration.length === 0) {
    mig.innerHTML = `<p>No DEX share shift ≥ 10pp since the previous snapshot (${d.prevSnapshotAt ?? "unknown"}). Liquidity stayed where it was.</p>`;
  } else {
    mig.innerHTML = `<table><thead><tr><th>Token</th><th>DEX</th><th>Previous share</th><th>Current share</th><th>Shift</th></tr></thead><tbody>` +
      d.migration
        .map(
          (m) => `<tr><td><strong>${m.symbol}</strong></td><td>${m.dex}</td>
            <td>${m.prevSharePct.toFixed(1)}%</td><td>${m.currSharePct.toFixed(1)}%</td>
            <td class="${m.shiftPp >= 0 ? "pos" : "neg"}">${m.shiftPp >= 0 ? "+" : ""}${m.shiftPp.toFixed(1)}pp</td></tr>`,
        )
        .join("") +
      "</tbody></table>";
  }
  const fv = document.getElementById("freshVolumeBody");
  fv.innerHTML =
    d.freshVolume.length === 0
      ? "<p class='muted'>No tracked token routes material volume through fresh pools right now.</p>"
      : d.freshVolume
          .slice(0, 6)
          .map(
            (f) => `<div class="bar-row"><span class="bar-label"><strong>${f.symbol}</strong> — ${fmtUsd(f.freshVolumeUsd)} in fresh pools</span>
              <span class="bar-track"><span class="bar-fill" style="display:block;width:${Math.min(100, f.freshSharePct)}%"></span></span>
              <span class="bar-val">${f.freshSharePct.toFixed(1)}% of its volume</span></div>`,
          )
          .join("");

  // Concentration — empty state is honest, not a broken table: the public
  // RPC rate-limits getTokenLargestAccounts on shared egress IPs.
  const concBody = document.querySelector("#concTable tbody");
  concBody.innerHTML =
    d.concentration.length === 0
      ? `<tr><td colspan="6" class="muted">No concentration data on this run — the public Solana RPC rate-limited
          <code>getTokenLargestAccounts</code> from this network (HTTP 429). The digest records the failure instead of
          inventing numbers. Set <code>SOLANA_RPC_URL</code> to a personal endpoint to populate this table.</td></tr>`
      : d.concentration
          .map(
            (c) => `<tr>
        <td><a href="${c.sourceUrl}" target="_blank" rel="noopener"><strong>${c.symbol}</strong></a></td>
        <td>${fmtPrice(c.priceUsd)}</td>
        <td>${c.metrics.top10Pct.toFixed(1)}%</td>
        <td>${c.metrics.hhi.toFixed(3)}</td>
        <td>${c.metrics.effectiveHolders.toFixed(1)}</td>
        <td><span class="badge ${c.metrics.band}">${c.metrics.band}</span></td>
      </tr>`,
          )
          .join("");

  // DEX share
  const maxVol = Math.max(...d.dexShare.map((x) => x.volume24hUsd), 1);
  document.getElementById("dexBody").innerHTML = d.dexShare
    .slice(0, 8)
    .map(
      (x) => `<div class="bar-row"><span class="bar-label"><strong>${x.dex}</strong> — ${x.pools} pools</span>
        <span class="bar-track"><span class="bar-fill" style="display:block;width:${((x.volume24hUsd / maxVol) * 100).toFixed(1)}%"></span></span>
        <span class="bar-val">${fmtUsd(x.volume24hUsd)}</span></div>`,
    )
    .join("");

  // Latest brief — plain-text preview (markdown syntax stripped).
  const briefsRes = await fetch("/api/briefs");
  const { briefs } = await briefsRes.json();
  if (briefs.length > 0) {
    const file = briefs[0];
    const md = await (await fetch(`/api/briefs/${file}`)).text();
    const plain = md
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\*\*/g, "")
      .replace(/`/g, "")
      .replace(/^#+\s*/gm, "");
    document.getElementById("briefBody").textContent = plain.split("\n").slice(0, 40).join("\n");
    document.getElementById("briefLink").href = `/brief/${file}`;
  } else {
    document.getElementById("briefBody").textContent = "No brief written yet.";
  }

  // ?shot=<section id> scrolls to a section after render (used for screenshots).
  const shot = new URLSearchParams(location.search).get("shot");
  if (shot) {
    const el = document.getElementById(shot);
    if (el) setTimeout(() => el.scrollIntoView(), 150);
  }
}

document.getElementById("refreshBtn").addEventListener("click", async () => {
  document.getElementById("refreshStatus").textContent = "refreshing… (live run takes ~1–2 min)";
  await load();
  document.getElementById("refreshStatus").textContent = "done";
});

load();
