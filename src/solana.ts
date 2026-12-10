/**
 * Solana RPC reads — read-only, no private keys, no signing.
 *
 * Used for the on-chain leg TailBrief cannot get from CoinGecko on a free
 * plan: mint account facts (decimals, supply, authorities) and the largest
 * token accounts, which feed the holder-concentration metrics
 * (see analytics.ts). Everything here is a plain JSON-RPC read.
 *
 * Default endpoint is the public mainnet RPC; override with SOLANA_RPC_URL
 * (e.g. https://solana-rpc.publicnode.com).
 */

import { Connection, PublicKey } from "@solana/web3.js";

export interface MintInfo {
  mint: string;
  decimals: number;
  supply: string;
  /** Human-readable supply (supply / 10^decimals). */
  supplyUi: number | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  sourceUrl: string;
}

export interface LargestAccount {
  address: string;
  amount: string;
  uiAmount: number | null;
  /** Share of total supply, when supply is known. */
  percent: number | null;
}

export class SolanaReader {
  private readonly conns: Connection[];
  readonly rpcUrl: string;

  constructor(rpcUrl?: string) {
    // Comma-separated list allowed: SOLANA_RPC_URL="https://a,https://b".
    // A failed call falls through to the next endpoint instead of dying.
    this.rpcUrl =
      rpcUrl ?? process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
    this.conns = this.rpcUrl.split(",").map(
      (u) =>
        new Connection(u.trim(), {
          commitment: "confirmed",
          // Fail fast on 429 instead of web3.js's built-in retry storm
          // (4 retries with backoff per call). The digest loop paces calls
          // and reports per-token failures instead.
          disableRetryOnRateLimit: true,
        }),
    );
  }

  /** Run fn against each endpoint in turn until one succeeds. */
  private async withConn<T>(fn: (conn: Connection) => Promise<T>): Promise<T> {
    let lastErr: Error | null = null;
    for (const conn of this.conns) {
      try {
        return await fn(conn);
      } catch (err) {
        lastErr = err as Error;
      }
    }
    throw lastErr ?? new Error("all Solana RPC endpoints failed");
  }

  /** Mint account facts + total supply, in one supply read. */
  async getMintInfo(mint: string): Promise<MintInfo> {
    const key = new PublicKey(mint);
    const [supply, info] = await Promise.all([
      this.withConn((c) => c.getTokenSupply(key)),
      this.withConn((c) => c.getParsedAccountInfo(key)),
    ]);
    const parsed: any = (info.value?.data as any)?.parsed?.info ?? {};
    const decimals = supply.value.decimals;
    const raw = BigInt(supply.value.amount);
    const supplyUi = Number(raw) / 10 ** decimals;
    return {
      mint,
      decimals,
      supply: supply.value.amount,
      supplyUi: Number.isFinite(supplyUi) ? supplyUi : null,
      mintAuthority: parsed.mintAuthority ?? null,
      freezeAuthority: parsed.freezeAuthority ?? null,
      sourceUrl: `https://solscan.io/token/${mint}`,
    };
  }

  /**
   * Largest token accounts (top 20 from the RPC). Shares are computed
   * against the on-chain supply fetched in the same call pair, so the
   * concentration metrics in analytics.ts are always supply-grounded.
   */
  async getLargestAccounts(mint: string): Promise<{
    supplyUi: number | null;
    accounts: LargestAccount[];
  }> {
    const key = new PublicKey(mint);
    const [largest, supply] = await Promise.all([
      this.withConn((c) => c.getTokenLargestAccounts(key)),
      this.withConn((c) => c.getTokenSupply(key)),
    ]);
    const decimals = supply.value.decimals;
    const total = Number(BigInt(supply.value.amount)) / 10 ** decimals;
    const accounts: LargestAccount[] = largest.value.map((a) => ({
      address: a.address.toBase58(),
      amount: a.amount,
      uiAmount: a.uiAmount ?? null,
      percent:
        a.uiAmount != null && Number.isFinite(total) && total > 0
          ? (a.uiAmount / total) * 100
          : null,
    }));
    return { supplyUi: Number.isFinite(total) ? total : null, accounts };
  }
}
