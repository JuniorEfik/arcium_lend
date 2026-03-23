import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import { AnchorProvider, Program, BN, Idl } from "@coral-xyz/anchor";
import { WalletContextState } from "@solana/wallet-adapter-react";
import {
  LENDING_POOL_PROGRAM_ID,
  TOKENS,
  HEALTH_CHECK_LTV_WARNING,
  HEALTH_CHECK_LTV_CRITICAL,
} from "@/config/constants";
import { getSolanaRpcConfig } from "@/lib/solana-rpc";
import { getAssociatedTokenAddress } from "@solana/spl-token";

// ─────────────────────────────────────────────────────────────────────────────
// CONNECTION
// Uses solana-rpc for multi-RPC + fallback; respects RPC switcher override.
// ─────────────────────────────────────────────────────────────────────────────

export function getConnection(): Connection {
  const { primaryUrl, fetch } = getSolanaRpcConfig();
  return new Connection(primaryUrl, { commitment: "confirmed", fetch });
}

// ─────────────────────────────────────────────────────────────────────────────
// PROVIDER & PROGRAM
// ─────────────────────────────────────────────────────────────────────────────

export function getProvider(wallet: WalletContextState): AnchorProvider {
  const connection = getConnection();
  return new AnchorProvider(
    connection,
    wallet as any,
    { commitment: "confirmed", preflightCommitment: "confirmed" }
  );
}

export function getLendingProgram(wallet: WalletContextState, idl: Idl): Program {
  const provider = getProvider(wallet);
  const idlWithAddress = { ...idl, address: LENDING_POOL_PROGRAM_ID.toBase58() };
  return new Program(idlWithAddress, provider);
}

// ─────────────────────────────────────────────────────────────────────────────
// PDA DERIVATION
// These mirror the seeds defined in the Anchor program's account constraints.
// ─────────────────────────────────────────────────────────────────────────────

export function getPoolStatePDA(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pool_state")],
    LENDING_POOL_PROGRAM_ID
  );
}

export function getUserPositionPDA(userPubkey: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("position"), userPubkey.toBuffer()],
    LENDING_POOL_PROGRAM_ID
  );
}

export function getPendingBorrowPDA(userPubkey: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pending_borrow"), userPubkey.toBuffer()],
    LENDING_POOL_PROGRAM_ID
  );
}

export function getPendingLiquidationPDA(borrowerPubkey: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pending_liq"), borrowerPubkey.toBuffer()],
    LENDING_POOL_PROGRAM_ID
  );
}

export function getPoolVaultPDA(mintPubkey: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("pool"), mintPubkey.toBuffer()],
    LENDING_POOL_PROGRAM_ID
  );
}

export function getSignPdaAccount(): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("ArciumSignerAccount")],
    LENDING_POOL_PROGRAM_ID
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ON-CHAIN DATA FETCHING
// ─────────────────────────────────────────────────────────────────────────────

export async function fetchPoolState(program: Program): Promise<PoolStateAccount | null> {
  try {
    const [poolPDA] = getPoolStatePDA();
    const poolState = await (program.account as any).poolState.fetch(poolPDA);
    return poolState as PoolStateAccount;
  } catch {
    return null;
  }
}

export async function fetchUserPosition(
  program: Program,
  userPubkey: PublicKey
): Promise<UserPositionAccount | null> {
  try {
    const [positionPDA] = getUserPositionPDA(userPubkey);
    const position = await (program.account as any).userPosition.fetch(positionPDA);
    return position as UserPositionAccount;
  } catch {
    return null;
  }
}

export async function fetchSolBalance(userPubkey: PublicKey): Promise<number> {
  const connection = getConnection();
  const lamports = await connection.getBalance(userPubkey);
  return lamports / 1e9;
}

export async function fetchTokenBalance(
  userPubkey: PublicKey,
  mintPubkey: PublicKey
): Promise<{ uiAmount: number; rawAmount: bigint }> {
  try {
    const connection = getConnection();
    const ata = await getAssociatedTokenAddress(mintPubkey, userPubkey);
    const info = await connection.getTokenAccountBalance(ata);
    return {
      uiAmount: info.value.uiAmount ?? 0,
      rawAmount: BigInt(info.value.amount),
    };
  } catch {
    return { uiAmount: 0, rawAmount: BigInt(0) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENT SUBSCRIPTION
// Subscribe to program events emitted by the lending pool callbacks.
// The HealthStatusUpdatedEvent is the main trigger for the OpenClaw agent.
// ─────────────────────────────────────────────────────────────────────────────

export function subscribeToHealthUpdates(
  program: Program,
  userPubkey: PublicKey,
  onUpdate: (event: HealthStatusUpdatedEvent) => void
): number {
  return program.addEventListener(
    "healthStatusUpdatedEvent",
    (event: HealthStatusUpdatedEvent) => {
      if (event.user.equals(userPubkey)) {
        onUpdate(event);
      }
    }
  );
}

export function subscribeToAllEvents(
  program: Program,
  handlers: {
    onHealthUpdate?: (e: HealthStatusUpdatedEvent) => void;
    onBorrow?: (e: BorrowExecutedEvent) => void;
    onRepayment?: (e: RepaymentEvent) => void;
    onCreditTierUpdate?: (e: CreditTierUpdatedEvent) => void;
  }
): number[] {
  const listeners: number[] = [];

  if (handlers.onHealthUpdate) {
    listeners.push(
      program.addEventListener("healthStatusUpdatedEvent", handlers.onHealthUpdate)
    );
  }
  if (handlers.onBorrow) {
    listeners.push(
      program.addEventListener("borrowExecutedEvent", handlers.onBorrow)
    );
  }
  if (handlers.onRepayment) {
    listeners.push(
      program.addEventListener("repaymentEvent", handlers.onRepayment)
    );
  }
  if (handlers.onCreditTierUpdate) {
    listeners.push(
      program.addEventListener("creditTierUpdatedEvent", handlers.onCreditTierUpdate)
    );
  }

  return listeners;
}

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT TYPES (mirrors Anchor IDL)
// ─────────────────────────────────────────────────────────────────────────────

export interface PoolStateAccount {
  authority: PublicKey;
  mxeAccount: PublicKey;
  totalLiquidity: BN;
  totalDebt: BN;
  utilizationRate: BN;
  baseInterestRate: BN;
  ltvWarningThreshold: number;
  ltvCriticalThreshold: number;
  liquidationBonus: number;
  isPaused: boolean;
}

export interface UserPositionAccount {
  owner: PublicKey;
  collateralMint: PublicKey;
  collateralAmount: BN;
  debtAmount: BN;
  interestRate: BN;
  arciumCommitment: number[];
  creditTier: { platinum?: {} } | { gold?: {} } | { silver?: {} } | { bronze?: {} } | { unrated?: {} };
  openedAt: BN;
  lastCheckedSlot: BN;
  lastHealthTier: number;
  autoRepayEnabled: boolean;
  autoRepayThreshold: number;
}

export interface HealthStatusUpdatedEvent {
  user: PublicKey;
  healthTier: number;
  slot: BN;
}

export interface BorrowExecutedEvent {
  user: PublicKey;
  amount: BN;
  rate: BN;
  ltvTier: number;
}

export interface RepaymentEvent {
  user: PublicKey;
  amount: BN;
  remainingDebt: BN;
}

export interface CreditTierUpdatedEvent {
  user: PublicKey;
  newTier: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// INTEREST ACCRUAL (mirrors program formula)
// ─────────────────────────────────────────────────────────────────────────────

/** Solana slots per year (~2.5 slots/sec). Must match program's SLOTS_PER_YEAR. */
const SLOTS_PER_YEAR = 78_840_000;

/**
 * Compute accrued interest since last_checked_slot. Matches on-chain formula.
 * Returns accrued amount in same units as debt (6 decimals).
 */
export function computeAccruedInterest(
  position: { debtAmount: { toNumber: () => number }; interestRate: { toNumber: () => number }; lastCheckedSlot: { toNumber: () => number } },
  currentSlot: number
): number {
  const debt = position.debtAmount.toNumber();
  if (debt <= 0) return 0;
  const anchor = position.lastCheckedSlot.toNumber();
  const slotsElapsed = Math.max(0, currentSlot - anchor);
  if (slotsElapsed === 0) return 0;
  const rateBps = position.interestRate.toNumber();
  const accrued = Math.floor((Number(debt) * rateBps * slotsElapsed) / (SLOTS_PER_YEAR * 10_000));
  return Math.min(accrued, Number.MAX_SAFE_INTEGER);
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute health tier from position collateral and debt (both public on-chain).
 * Uses same thresholds as MXE: ltv_warning=67, ltv_critical=91.
 * Use this for display when MXE callback may not have run or failed.
 */
export function computeHealthTierFromPosition(position: {
  collateralAmount: { toString: () => string };
  debtAmount: { toString: () => string };
}): number {
  const collateral = BigInt(position.collateralAmount.toString());
  const debt = BigInt(position.debtAmount.toString());
  if (debt === 0n) return 0; // Healthy when no debt
  if (collateral === 0n) return 3; // Critical
  const ltvPct = Number((debt * 100n) / collateral);
  if (ltvPct >= HEALTH_CHECK_LTV_CRITICAL) return 2; // Danger (maps to tier 2)
  if (ltvPct >= HEALTH_CHECK_LTV_WARNING) return 1; // Warning
  return 0; // Healthy
}

export function creditTierFromAccount(
  tier: UserPositionAccount["creditTier"]
): number {
  if (tier === null || tier === undefined) return 4;
  if (typeof tier === "number") return Math.min(4, Math.max(0, tier));
  if (typeof tier !== "object") return 4;
  if ("platinum" in tier) return 0;
  if ("gold" in tier) return 1;
  if ("silver" in tier) return 2;
  if ("bronze" in tier) return 3;
  return 4;
}

export function formatBasisPoints(bps: BN | number): string {
  const n = typeof bps === "number" ? bps : bps.toNumber();
  return `${(n / 100).toFixed(2)}%`;
}

export function formatUtilization(utilizationBps: BN | number): string {
  const n = typeof utilizationBps === "number" ? utilizationBps : utilizationBps.toNumber();
  return `${(n / 100).toFixed(1)}%`;
}
