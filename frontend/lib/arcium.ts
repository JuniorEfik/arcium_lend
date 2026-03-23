/**
 * Arcium MXE Client Utilities
 *
 * Handles client-side encryption of inputs for confidential instructions
 * and decryption of results returned by the Arcium MPC cluster.
 *
 * Uses:
 *   @arcium-hq/client  — RescueCipher, x25519 key exchange, MXE pubkey fetch
 *   @coral-xyz/anchor  — AnchorProvider, BN
 */

import {
  RescueCipher,
  getArciumEnv,
  awaitComputationFinalization,
  getMXEPublicKey,
} from "@arcium-hq/client";
import { x25519 } from "@noble/curves/ed25519";
import { randomBytes } from "crypto";
import { BN, AnchorProvider } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { LENDING_POOL_PROGRAM_ID, HEALTH_TIERS, LTV_TIERS, CREDIT_TIERS } from "@/config/constants";
import type { HealthTier, CreditTier } from "@/config/constants";

// ─────────────────────────────────────────────────────────────────────────────
// MXE PUBLIC KEY
// Fetched once and cached. The MXE cluster's x25519 public key is used to
// derive the shared secret for encrypting inputs.
// ─────────────────────────────────────────────────────────────────────────────

let cachedMxePublicKey: Uint8Array | null = null;

export async function getMxePublicKey(provider: AnchorProvider): Promise<Uint8Array> {
  if (cachedMxePublicKey) return cachedMxePublicKey;

  // Retry up to 5 times — MXE key may take a moment to be available on devnet
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const key = await getMXEPublicKey(provider, LENDING_POOL_PROGRAM_ID);
      if (!key) continue;
      cachedMxePublicKey = key;
      return key;
    } catch {
      if (attempt < 4) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("Failed to fetch MXE public key after 5 attempts");
}

// ─────────────────────────────────────────────────────────────────────────────
// ENCRYPTION HELPERS
// All sensitive position data must be encrypted before being sent to the MXE.
// ─────────────────────────────────────────────────────────────────────────────

export interface EncryptedInput {
  ciphertext: Uint8Array;   // [u8; 32] — single value (legacy)
  ciphertexts?: Uint8Array[]; // For structs: one [u8;32] per field (e.g. LtvInputs has 4)
  pubKey: Uint8Array;        // Client's x25519 public key [u8; 32]
  nonce: BN;                 // u128 nonce as BN for Anchor instruction
  sharedSecret: Uint8Array;  // Kept for decryption; never sent on-chain
  nonceBytes: Buffer;        // Raw nonce bytes for cipher.decrypt()
}

/**
 * Encrypts an array of BigInt values (representing struct fields) for the MXE.
 * Returns all ciphertexts (one per value). Use ciphertexts for multi-field structs
 * like LtvInputs; ciphertext = ciphertexts[0] for backward compat.
 */
export async function encryptForMxe(
  values: bigint[],
  mxePublicKey: Uint8Array
): Promise<EncryptedInput> {
  const privateKey = x25519.utils.randomSecretKey();
  const pubKey = x25519.getPublicKey(privateKey);
  const sharedSecret = x25519.getSharedSecret(privateKey, mxePublicKey);
  const nonceBytes = randomBytes(16);
  const cipher = new RescueCipher(sharedSecret);
  const rawCiphertexts = cipher.encrypt(values, nonceBytes);
  const ciphertexts = rawCiphertexts.map((ct) => new Uint8Array(ct));

  return {
    ciphertext: ciphertexts[0],
    ciphertexts: ciphertexts,
    pubKey,
    nonce: new BN(Buffer.from(nonceBytes).readBigUInt64LE().toString()),
    sharedSecret,
    nonceBytes,
  };
}

/**
 * Decrypts a ciphertext returned by the MXE callback (SharedEncryptedStruct).
 */
export function decryptFromMxe(
  ciphertexts: Uint8Array[],
  sharedSecret: Uint8Array,
  nonceBytes: Buffer | Uint8Array
): bigint[] {
  const cipher = new RescueCipher(sharedSecret);
  const asNumberArrays = ciphertexts.map((ct) => Array.from(ct));
  return cipher.decrypt(asNumberArrays, nonceBytes);
}

// ─────────────────────────────────────────────────────────────────────────────
// LTV CHECK INPUT ENCRYPTION
// ─────────────────────────────────────────────────────────────────────────────

export interface LtvInputs {
  collateralUsd: bigint;        // USD value × 1e6
  debtUsd: bigint;              // USD value × 1e6
  ltvWarningThreshold: number;  // e.g. 75
  ltvCriticalThreshold: number; // e.g. 85
}

export async function encryptLtvInputs(
  inputs: LtvInputs,
  mxePublicKey: Uint8Array
): Promise<EncryptedInput> {
  return encryptForMxe(
    [
      inputs.collateralUsd,
      inputs.debtUsd,
      BigInt(inputs.ltvWarningThreshold),
      BigInt(inputs.ltvCriticalThreshold),
    ],
    mxePublicKey
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// HEALTH FACTOR CHECK INPUT ENCRYPTION
// ─────────────────────────────────────────────────────────────────────────────

export interface HealthFactorInputs {
  collateralValues: bigint[];   // Up to 5 assets, USD × 1e6, zero-pad unused
  liqThresholds: number[];      // Per-asset liquidation thresholds (%)
  totalDebtUsd: bigint;         // Total debt USD × 1e6
}

export async function encryptHealthFactorInputs(
  inputs: HealthFactorInputs,
  mxePublicKey: Uint8Array
): Promise<EncryptedInput> {
  // Pad arrays to MAX_ASSETS = 5
  const padded = (arr: bigint[], len: number): bigint[] => [
    ...arr,
    ...Array(Math.max(0, len - arr.length)).fill(BigInt(0)),
  ];

  const collateralValues = padded(inputs.collateralValues, 5);
  const liqThresholds = inputs.liqThresholds
    .slice(0, 5)
    .concat(Array(Math.max(0, 5 - inputs.liqThresholds.length)).fill(0))
    .map(BigInt);

  return encryptForMxe(
    [...collateralValues, ...liqThresholds, inputs.totalDebtUsd],
    mxePublicKey
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// CREDIT SCORE INPUT ENCRYPTION
// ─────────────────────────────────────────────────────────────────────────────

export interface CreditInputs {
  repaymentCount: number;
  lateRepaymentCount: number;
  liquidationCount: number;
  collateralDiversity: number;
  positionAgeDays: number;
  walletAgeDays: number;
  txVolumeUsdK: number;
}

export async function encryptCreditInputs(
  inputs: CreditInputs,
  mxePublicKey: Uint8Array
): Promise<EncryptedInput> {
  return encryptForMxe(
    [
      BigInt(inputs.repaymentCount),
      BigInt(inputs.lateRepaymentCount),
      BigInt(inputs.liquidationCount),
      BigInt(inputs.collateralDiversity),
      BigInt(inputs.positionAgeDays),
      BigInt(inputs.walletAgeDays),
      BigInt(inputs.txVolumeUsdK),
    ],
    mxePublicKey
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// COMPUTATION FINALIZATION HELPER
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Awaits finalization of an Arcium MXE computation.
 * The MPC cluster executes the circuit and invokes our callback instruction.
 * This typically takes 5–30 seconds depending on cluster load.
 */
export async function waitForComputation(
  provider: AnchorProvider,
  computationOffset: BN
): Promise<string> {
  return awaitComputationFinalization(
    provider,
    computationOffset,
    LENDING_POOL_PROGRAM_ID,
    "confirmed"
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// DISPLAY HELPERS
// ─────────────────────────────────────────────────────────────────────────────

export function getHealthTierDisplay(tier: number) {
  const t = HEALTH_TIERS[tier as HealthTier] ?? HEALTH_TIERS[0];
  return t;
}

export function getLtvTierDisplay(tier: number) {
  return LTV_TIERS[tier as keyof typeof LTV_TIERS] ?? LTV_TIERS[0];
}

export function getCreditTierDisplay(tier: number) {
  const t = CREDIT_TIERS[tier as CreditTier] ?? CREDIT_TIERS[4];
  return t;
}

/**
 * Returns the Arcium environment configuration for tests and scripts.
 * Reads ARCIUM_CLUSTER_OFFSET from environment (set in Arcium.toml or .env).
 */
export function getArciumEnvironment() {
  return getArciumEnv();
}
