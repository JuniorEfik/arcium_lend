import { PublicKey, clusterApiUrl } from "@solana/web3.js";

// ─────────────────────────────────────────────────────────────────────────────
// NETWORK CONFIGURATION
// RPC: use getPrimaryRpcUrl() / getSolanaRpcConfig() from @/lib/solana-rpc
// ─────────────────────────────────────────────────────────────────────────────

export const CLUSTER = (process.env.NEXT_PUBLIC_SOLANA_CLUSTER as "devnet" | "mainnet-beta") ?? "devnet";

// ─────────────────────────────────────────────────────────────────────────────
// PROGRAM IDs
// Replace with deployed program IDs after running `arcium deploy`
// ─────────────────────────────────────────────────────────────────────────────

export const LENDING_POOL_PROGRAM_ID = new PublicKey(
  process.env.NEXT_PUBLIC_LENDING_POOL_PROGRAM_ID ?? "REPLACE_WITH_DEPLOYED_PROGRAM_ID"
);

// ─────────────────────────────────────────────────────────────────────────────
// SPL TOKEN MINTS (Solana devnet)
// ─────────────────────────────────────────────────────────────────────────────

export const TOKENS = {
  USDC: {
    symbol: "USDC",
    name: "USD Coin",
    mint: new PublicKey(
      CLUSTER === "mainnet-beta"
        ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
        : "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"  // devnet USDC
    ),
    decimals: 6,
    logoUri: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v/logo.png",
  },
  SOL: {
    symbol: "SOL",
    name: "Solana",
    mint: new PublicKey("So11111111111111111111111111111111111111112"),
    decimals: 9,
    logoUri: "https://raw.githubusercontent.com/solana-labs/token-list/main/assets/mainnet/So11111111111111111111111111111111111111112/logo.png",
  },
  BONK: {
    symbol: "BONK",
    name: "Bonk",
    mint: new PublicKey(
      CLUSTER === "mainnet-beta"
        ? "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"
        : "Ugh93FJHZV8hNZ5e1Te1hfC4DT5EHQRFHSxS9K5JZCD"  // devnet placeholder
    ),
    decimals: 5,
    logoUri: "https://arweave.net/hQiPZOsRZXGXBJd_82PhVdlM_hACsT_q6wqwf5cSY7I",
  },
} as const;

export type TokenSymbol = keyof typeof TOKENS;

// ─────────────────────────────────────────────────────────────────────────────
// PROTOCOL CONSTANTS (mirrors PoolState defaults)
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_LTV_WARNING = 75;     // 75%
export const DEFAULT_LTV_CRITICAL = 85;    // 85%
export const DEFAULT_LIQUIDATION_BONUS = 5; // 5%
export const DEFAULT_BASE_RATE_BPS = 500;  // 5% annual in basis points

// Health check uses check_ltv with ltv_warning=67, ltv_critical=91 (HF tiers)
// LTV = debt/collateral * 100. tier 0=Healthy (LTV<67), 1=Warning (67–91), 2=Danger (≥91)
export const HEALTH_CHECK_LTV_WARNING = 67;
export const HEALTH_CHECK_LTV_CRITICAL = 91;

// Health tier labels — maps the u8 from the MXE callback
export const HEALTH_TIERS = {
  0: { label: "Healthy",  color: "emerald", description: "HF ≥ 1.5" },
  1: { label: "Warning",  color: "yellow",  description: "1.3 ≤ HF < 1.5" },
  2: { label: "Danger",   color: "orange",  description: "1.1 ≤ HF < 1.3" },
  3: { label: "Critical", color: "red",     description: "HF < 1.1 — at risk of liquidation" },
} as const;

export type HealthTier = keyof typeof HEALTH_TIERS;

// LTV tier labels
export const LTV_TIERS = {
  0: { label: "Safe",     color: "emerald" },
  1: { label: "Warning",  color: "yellow"  },
  2: { label: "Critical", color: "red"     },
} as const;

// Credit tier labels — maps the u8 from compute_credit_score callback
export const CREDIT_TIERS = {
  0: { label: "Platinum", color: "violet",  modifier: "-1.5%", description: "Elite borrower" },
  1: { label: "Gold",     color: "yellow",  modifier: "-0.75%", description: "Excellent history" },
  2: { label: "Silver",   color: "slate",   modifier: "Base",   description: "Good standing" },
  3: { label: "Bronze",   color: "amber",   modifier: "+0.5%",  description: "Building history" },
  4: { label: "Unrated",  color: "gray",    modifier: "+1.0%",  description: "No history yet" },
} as const;

export type CreditTier = keyof typeof CREDIT_TIERS;

// ─────────────────────────────────────────────────────────────────────────────
// ARCIUM CONFIG
// ─────────────────────────────────────────────────────────────────────────────

export const ARCIUM_MXE_ENDPOINT = "https://mxe.arcium.network/v1/query";
export const ARCIUM_CLUSTER_OFFSET = Number(process.env.NEXT_PUBLIC_ARCIUM_CLUSTER_OFFSET) || 456;
