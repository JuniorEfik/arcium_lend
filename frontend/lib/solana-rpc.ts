/**
 * Solana RPC with fallback and easy switching.
 * Adapted from GhostFlow: multi-RPC support, automatic fallback on 429/5xx.
 *
 * Env vars (all optional):
 *   NEXT_PUBLIC_RPC_ENDPOINT or NEXT_PUBLIC_SOLANA_RPC or NEXT_PUBLIC_SOLANA_RPC_1 = primary
 *   NEXT_PUBLIC_SOLANA_RPC_2 … RPC_6 = fallbacks
 *   NEXT_PUBLIC_SOLANA_CLUSTER = devnet | mainnet-beta (for defaults when no custom RPCs)
 */

import { clusterApiUrl } from "@solana/web3.js";

const DEFAULT_DEVNET = "https://api.devnet.solana.com";
const DEFAULT_MAINNET = "https://solana-rpc.publicnode.com";

// Runtime override (e.g. from RPC switcher UI). Set to null to use env defaults.
let rpcOverride: string | null = null;

export function getSolanaRpcUrls(): string[] {
  const primary =
    process.env.NEXT_PUBLIC_RPC_ENDPOINT ??
    process.env.NEXT_PUBLIC_SOLANA_RPC ??
    process.env.NEXT_PUBLIC_SOLANA_RPC_1;
  const fallbacks = [
    process.env.NEXT_PUBLIC_SOLANA_RPC_2,
    process.env.NEXT_PUBLIC_SOLANA_RPC_3,
    process.env.NEXT_PUBLIC_SOLANA_RPC_4,
    process.env.NEXT_PUBLIC_SOLANA_RPC_5,
    process.env.NEXT_PUBLIC_SOLANA_RPC_6,
  ].filter((u): u is string => !!u);

  const urls: string[] = [];
  if (primary) urls.push(primary);
  urls.push(...fallbacks);

  if (urls.length === 0) {
    const cluster =
      (process.env.NEXT_PUBLIC_SOLANA_CLUSTER as "devnet" | "mainnet-beta") ?? "devnet";
    urls.push(
      cluster === "mainnet-beta" ? DEFAULT_MAINNET : clusterApiUrl("devnet") || DEFAULT_DEVNET
    );
  }
  return urls;
}

export function getPrimaryRpcUrl(): string {
  if (rpcOverride) return rpcOverride;
  return getSolanaRpcUrls()[0];
}

/**
 * Call from RPC switcher when user selects a specific RPC.
 * Pass null to reset to env default.
 */
export function setRpcOverride(url: string | null): void {
  rpcOverride = url;
}

/**
 * Creates a fetch that tries each RPC URL in order on failure (429, 5xx, or network error).
 */
export function createSolanaFallbackFetch(urls: string[]): typeof fetch {
  if (urls.length <= 1) {
    return fetch.bind(globalThis);
  }

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let lastError: unknown;
    for (let i = 0; i < urls.length; i++) {
      const target = i === 0 ? input : urls[i];
      try {
        const res = await fetch(target, init);
        if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
          lastError = new Error(`RPC returned ${res.status}`);
          continue;
        }
        return res;
      } catch (e) {
        lastError = e;
        continue;
      }
    }
    throw lastError ?? new Error("All Solana RPC endpoints failed");
  };
}

/**
 * Returns fetch function and URL list for current config (respects override).
 */
export function getSolanaRpcConfig(): {
  primaryUrl: string;
  urls: string[];
  fetch: typeof fetch;
} {
  const urls = getSolanaRpcUrls();
  const primaryUrl = getPrimaryRpcUrl();
  // When override is set, use only that URL for fetch (no fallback to others)
  const effectiveUrls = rpcOverride ? [rpcOverride] : urls;
  const customFetch = createSolanaFallbackFetch(effectiveUrls);
  return { primaryUrl, urls, fetch: customFetch };
}
