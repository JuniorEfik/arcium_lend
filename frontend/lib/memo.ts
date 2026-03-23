import { TransactionInstruction } from "@solana/web3.js";
import { createMemoInstruction } from "@solana/spl-memo";

/**
 * Creates a memo instruction for USDC transactions.
 * Wallets like Phantom may display this in the transaction confirmation.
 * Keeps memo short to stay under ~566 byte limit for unsigned memo.
 */
export function createUsdcMemoInstruction(action: string, amountUsdc: string): TransactionInstruction {
  const memo = `ArciumLend: ${action} ${amountUsdc} USDC`;
  return createMemoInstruction(memo);
}
