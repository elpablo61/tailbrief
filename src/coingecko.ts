/**
 * CoinGecko client — the data heart of TailBrief.
 *
 * Three modes, picked by env:
 *   COINGECKO_PLAN=keyless (default) → public GeckoTerminal API, no key.
 *     Same JSON shapes as the CoinGecko Onchain API, lower rate limit.
 *   COINGECKO_PLAN=demo → https://api.coingecko.com/api/v3 + x-cg-demo-api-key
 *   COINGECKO_PLAN=pro  → https://pro-api.coingecko.com/api/v3 + x-cg-pro-api-key
 *
 * Endpoints used (all on the Onchain API; the keyless GeckoTerminal host
 * uses the SAME paths WITHOUT the `/onchain` prefix — see `onchain()`):
 *   GET /onchain/networks/solana/trending_pools
 *   GET /onchain/networks/solana/new_pools
 *   GET /onchain/networks/solana/pools/{address}
 *   GET /onchain/networks/solana/tokens/{mint}?include=top_pools
 *   GET /onchain/networks/solana/pools/{pool}/ohlcv/{timeframe}
 *   GET /onchain/simple/networks/solana/token_price/{addresses} (demo/pro)
 *       keyless equivalent: GET /networks/solana/tokens/multi/{addresses}
 *   GET /onchain/search/pools?query=… (demo/pro)
 *       keyless equivalent: GET /search/pools?query=…
 *
 * Rate-limit pacing: Demo ≈ 30 calls/min, keyless is lower, so every
 * request passes through a pacer (min interval between calls) plus a small
 * TTL cache. 429 / 5xx responses are retried with exponential backoff.
 */

export type CoinGeckoPlan = "demo" | "pro" | "keyless";

export interface PoolSummary {
  address: string;
  name: string;
  dex: string;
  baseMint: string;
  baseSymbol: string;
  baseName: string;
  priceUsd: number | null;
  reserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number | null;
  priceChange1hPct: number | null;
  txns24h: number;
  buys24h: number;
  sells24h: number;
  poolCreatedAt: string | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  url: string;
}

export interface TokenSnapshot {
  mint: string;
  name: string;
  symbol: string;
  decimals: number;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  priceChange24hPct: number | null;
  coingeckoCoinId: string | null;
  pools: PoolSummary[];
  fetchedAt: string;
  sourceUrl: string;
}

export interface OhlcvCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

const KEYLESS_BASE = "https://api.geckoterminal.com/api/v2";
const DEMO_BASE = "https://api.coingecko.com/api/v3";
const PRO_BASE = "https://pro-api.coingecko.com/api/v3";

function planFromEnv(): CoinGeckoPlan {
  const p = (process.env.COINGECKO_PLAN ?? "keyless").toLowerCase();
  if (p === "demo" || p === "pro") return p;
  return "keyless";
}

/** Minimal interval between API calls per plan (ms). Demo ≈ 30/min. */
const MIN_INTERVAL_MS: Record<CoinGeckoPlan, number> = {
  demo: 2100,
  pro: 500,
  // Keyless shares a low limit and often sits behind a shared egress IP,
  // so pace it slower than the nominal limit.
  keyless: 3000,
};

const CACHE_TTL_MS: Record<string, number> = {
  pools: 60_000,
  token: 60_000,
  ohlcv: 5 * 60_000,
  prices: 60_000,
  search: 60_000,
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function parsePool(p: any): PoolSummary {
  const a = p?.attributes ?? {};
  const rel = p?.relationships ?? {};
  const baseId: string = rel.base_token?.data?.id ?? "";
  const baseMint = baseId.startsWith("solana_") ? baseId.slice("solana_".length) : baseId;
  return {
    address: a.address as string,
    name: a.name as string,
    dex: rel.dex?.data?.id ?? "unknown",
    baseMint,
    baseSymbol: a.base_token_symbol ?? a.name?.split(" / ")[0] ?? "unknown",
    baseName: a.base_token_name ?? a.name ?? "unknown",
    priceUsd: num(a.base_token_price_usd),
    reserveUsd: num(a.reserve_in_usd) ?? 0,
    volume24hUsd: num(a.volume_usd?.h24) ?? 0,
    priceChange24hPct: num(a.price_change_percentage?.h24),
    priceChange1hPct: num(a.price_change_percentage?.h1),
    txns24h:
      (num(a.transactions?.h24?.buys) ?? 0) + (num(a.transactions?.h24?.sells) ?? 0),
    buys24h: num(a.transactions?.h24?.buys) ?? 0,
    sells24h: num(a.transactions?.h24?.sells) ?? 0,
    poolCreatedAt: a.pool_created_at ?? null,
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: num(a.market_cap_usd),
    url: `https://www.geckoterminal.com/solana/pools/${a.address}`,
  };
}

export class CoinGeckoClient {
  readonly plan: CoinGeckoPlan;
  private readonly apiKey: string | undefined;
  private base: string;
  private lastCallAt = 0;
  private cache = new Map<string, { at: number; data: unknown }>();

  constructor(opts?: { plan?: CoinGeckoPlan; apiKey?: string }) {
    this.plan = opts?.plan ?? planFromEnv();
    this.apiKey = opts?.apiKey ?? process.env.COINGECKO_API_KEY;
    this.base =
      this.plan === "demo" ? DEMO_BASE : this.plan === "pro" ? PRO_BASE : KEYLESS_BASE;
    if (this.plan !== "keyless" && !this.apiKey) {
      console.warn(
        `[coingecko] COINGECKO_PLAN=${this.plan} but no COINGECKO_API_KEY set — falling back to keyless mode.`,
      );
      this.plan = "keyless";
      this.base = KEYLESS_BASE;
    }
  }

  get modeLabel(): string {
    return this.plan === "keyless"
      ? "keyless (GeckoTerminal, no key)"
      : `${this.plan} plan (${this.plan === "demo" ? "api.coingecko.com" : "pro-api.coingecko.com"})`;
  }

  /**
   * Path helper. CoinGecko's own API nests Onchain under `/onchain/...`;
   * GeckoTerminal (keyless mode) uses the same resource paths WITHOUT the
   * `/onchain` prefix. Callers pass the unprefixed resource path.
   */
  private onchain(path: string): string {
    return this.plan === "keyless" ? path : `/onchain${path}`;
  }

  private async pacedFetch(path: string, cacheKey: string, ttlMs: number): Promise<any> {
    const cached = this.cache.get(cacheKey);
    if (cached && Date.now() - cached.at < ttlMs) return cached.data;

    const wait = MIN_INTERVAL_MS[this.plan] - (Date.now() - this.lastCallAt);
    if (wait > 0) await sleep(wait);

    const headers: Record<string, string> = { accept: "application/json" };
    if (this.plan === "demo") headers["x-cg-demo-api-key"] = this.apiKey!;
    if (this.plan === "pro") headers["x-cg-pro-api-key"] = this.apiKey!;

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        this.lastCallAt = Date.now();
        const res = await fetch(this.base + path, { headers });
        if (res.status === 429 || res.status >= 500) {
          const retryAfter = Number(res.headers.get("retry-after") ?? 0) * 1000;
          await sleep(Math.max(retryAfter, 2000 * 2 ** attempt));
          lastErr = new Error(`CoinGecko HTTP ${res.status} on ${path}`);
          continue;
        }
        if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status} on ${path}`);
        const data = await res.json();
        this.cache.set(cacheKey, { at: Date.now(), data });
        return data;
      } catch (err) {
        lastErr = err as Error;
        await sleep(1000 * 2 ** attempt);
      }
    }
    throw lastErr ?? new Error(`CoinGecko request failed: ${path}`);
  }

  /** Trending pools on Solana — the raw material for the movers ranking. */
  async getTrendingPools(page = 1): Promise<PoolSummary[]> {
    const path = this.onchain(`/networks/solana/trending_pools?page=${page}`);
    const data = await this.pacedFetch(path, `trending:${page}`, CACHE_TTL_MS.pools);
    return (data?.data ?? []).map(parsePool);
  }

  /** Newest pools on Solana — the raw material for the fresh-pools table. */
  async getNewPools(page = 1): Promise<PoolSummary[]> {
    const path = this.onchain(`/networks/solana/new_pools?page=${page}`);
    const data = await this.pacedFetch(path, `new:${page}`, CACHE_TTL_MS.pools);
    return (data?.data ?? []).map(parsePool);
  }

  /** One pool by address. */
  async getPool(address: string): Promise<PoolSummary> {
    const path = this.onchain(`/networks/solana/pools/${address}`);
    const data = await this.pacedFetch(path, `pool:${address}`, CACHE_TTL_MS.pools);
    return parsePool(data?.data);
  }

  /** Token + top pools. The reference price is `price_usd` (aggregated). */
  async getToken(mint: string): Promise<TokenSnapshot> {
    const path = this.onchain(`/networks/solana/tokens/${mint}?include=top_pools`);
    const data = await this.pacedFetch(path, `token:${mint}`, CACHE_TTL_MS.token);
    const a = data?.data?.attributes ?? {};
    const pools: PoolSummary[] = (data?.included ?? [])
      .filter((p: any) => p?.type === "pool")
      .map(parsePool);
    return {
      mint,
      name: a.name ?? "unknown",
      symbol: a.symbol ?? "unknown",
      decimals: Number(a.decimals ?? 0),
      priceUsd: num(a.price_usd),
      fdvUsd: num(a.fdv_usd),
      marketCapUsd: num(a.market_cap_usd),
      volume24hUsd: num(a.volume_usd?.h24),
      priceChange24hPct: num(a.price_change_percentage?.h24),
      coingeckoCoinId: a.coingecko_coin_id ?? null,
      pools,
      fetchedAt: new Date().toISOString(),
      sourceUrl:
        this.plan === "keyless"
          ? `https://www.geckoterminal.com/solana/tokens/${mint}`
          : `https://www.coingecko.com/en/coins/${a.coingecko_coin_id ?? mint}`,
    };
  }

  /** Hourly OHLCV for a pool (default last 24 candles). */
  async getPoolOhlcv(
    pool: string,
    opts?: { timeframe?: "minute" | "hour" | "day"; aggregate?: number; limit?: number },
  ): Promise<OhlcvCandle[]> {
    const tf = opts?.timeframe ?? "hour";
    const agg = opts?.aggregate ?? 1;
    const limit = opts?.limit ?? 24;
    const path = this.onchain(
      `/networks/solana/pools/${pool}/ohlcv/${tf}?aggregate=${agg}&limit=${limit}`,
    );
    const data = await this.pacedFetch(
      path,
      `ohlcv:${pool}:${tf}:${agg}:${limit}`,
      CACHE_TTL_MS.ohlcv,
    );
    const list = data?.data?.attributes?.ohlcv_list ?? [];
    return list.map((c: number[]) => ({
      timestamp: c[0],
      open: c[1],
      high: c[2],
      low: c[3],
      close: c[4],
      volumeUsd: c[5],
    }));
  }

  /** Batch prices for up to 30 addresses in one call. */
  async getTokenPrices(mints: string[]): Promise<Record<string, number | null>> {
    const out: Record<string, number | null> = {};
    for (let i = 0; i < mints.length; i += 30) {
      const chunk = mints.slice(i, i + 30);
      const joined = chunk.join(",");
      const path =
        this.plan === "keyless"
          ? `/networks/solana/tokens/multi/${joined}`
          : `/onchain/simple/networks/solana/token_price/${joined}`;
      const data = await this.pacedFetch(path, `prices:${joined}`, CACHE_TTL_MS.prices);
      if (this.plan === "keyless") {
        for (const t of data?.data ?? []) {
          const a = t.attributes ?? {};
          out[a.address] = num(a.price_usd);
        }
      } else {
        const map = data?.data?.attributes?.token_prices ?? {};
        for (const [addr, price] of Object.entries(map)) {
          out[addr] = num(price);
        }
      }
    }
    for (const m of mints) if (!(m in out)) out[m] = null;
    return out;
  }

  /** Pool search — used to resolve a symbol/name to a mint. */
  async searchPools(query: string): Promise<PoolSummary[]> {
    const path = this.onchain(
      `/search/pools?query=${encodeURIComponent(query)}${this.plan === "keyless" ? "&page=1" : ""}`,
    );
    const data = await this.pacedFetch(path, `search:${query}`, CACHE_TTL_MS.search);
    return (data?.data ?? []).map(parsePool);
  }

  clearCache(): void {
    this.cache.clear();
  }
}
