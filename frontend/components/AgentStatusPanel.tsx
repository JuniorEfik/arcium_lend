"use client";

import { useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { Bot, Activity, RefreshCw } from "lucide-react";
import { HealthStatusBadge } from "./HealthStatusBadge";
import {
  getProvider,
  getLendingProgram,
  getPoolStatePDA,
  getUserPositionPDA,
  getPoolVaultPDA,
  getSignPdaAccount,
  computeHealthTierFromPosition,
  computeAccruedInterest,
  type UserPositionAccount,
  type PoolStateAccount,
} from "@/lib/solana";
import { encryptLtvInputs, getMxePublicKey, waitForComputation } from "@/lib/arcium";
import { LENDING_POOL_PROGRAM_ID, ARCIUM_CLUSTER_OFFSET } from "@/config/constants";
import { BN } from "@coral-xyz/anchor";
import { getAssociatedTokenAddress } from "@solana/spl-token";
import type { Idl } from "@coral-xyz/anchor";
import clsx from "clsx";

import lendingPoolIdl from "@/lib/idl.json";

interface Props {
  position: UserPositionAccount | null;
  poolState: PoolStateAccount | null;
  wallet: any;
  walletPublicKey: PublicKey;
  connection: any;
  onRefresh: () => void;
  onError: (message: string, suggestion?: string) => void;
  onSuccess: (message: string) => void;
}

export function AgentStatusPanel({
  position,
  poolState,
  wallet,
  walletPublicKey,
  connection,
  onRefresh,
  onError,
  onSuccess,
}: Props) {
  const [isChecking, setIsChecking] = useState(false);
  const [isTogglingAutoRepay, setIsTogglingAutoRepay] = useState(false);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const autoRepayEnabled = position?.autoRepayEnabled ?? false;

  const handleManualCheck = async () => {
    if (!position || !poolState || !wallet.connected) return;
    setIsChecking(true);
    try {
      const provider = getProvider(wallet);
      const program = getLendingProgram(wallet, lendingPoolIdl as Idl);
      const mxePublicKey = await getMxePublicKey(provider);
      const currentSlot = await connection.getSlot();
      const accrued = currentSlot > 0 ? computeAccruedInterest(position, currentSlot) : 0;

      const collateralUsd = BigInt(position.collateralAmount.toString());
      const debtUsd = BigInt(position.debtAmount.toString()) + BigInt(accrued);
      const encrypted = await encryptLtvInputs(
        {
          collateralUsd,
          debtUsd,
          ltvWarningThreshold: 67,
          ltvCriticalThreshold: 91,
        },
        mxePublicKey
      );

      const randBytes = new Uint8Array(8);
      if (typeof window !== "undefined" && window.crypto) {
        window.crypto.getRandomValues(randBytes);
      }
      const computationOffset = new BN(
        Buffer.from(randBytes).readBigUInt64LE(0).toString()
      );

      const {
        getClusterAccAddress,
        getCompDefAccAddress,
        getCompDefAccOffset,
        getComputationAccAddress,
        getMempoolAccAddress,
        getExecutingPoolAccAddress,
        getMXEAccAddress,
      } = await import("@arcium-hq/client");
      const [poolPDA] = getPoolStatePDA();
      const [positionPDA] = getUserPositionPDA(walletPublicKey);
      const collateralMint = position.collateralMint as PublicKey;
      const [poolVaultPDA] = getPoolVaultPDA(collateralMint);
      const userTokenAccount = await getAssociatedTokenAddress(
        collateralMint,
        walletPublicKey
      );
      const [healthCheckStatePDA] = PublicKey.findProgramAddressSync(
        [Buffer.from("health_check"), walletPublicKey.toBuffer()],
        LENDING_POOL_PROGRAM_ID
      );
      const signPdaAccount = getSignPdaAccount()[0];
      const mxeAccount = getMXEAccAddress(LENDING_POOL_PROGRAM_ID);
      const compDefOffset = Buffer.from(
        getCompDefAccOffset("check_ltv")
      ).readUInt32LE(0);
      const compDefAccount = getCompDefAccAddress(
        LENDING_POOL_PROGRAM_ID,
        compDefOffset
      );
      const clusterAccount = getClusterAccAddress(ARCIUM_CLUSTER_OFFSET);
      const mempoolAccount = getMempoolAccAddress(ARCIUM_CLUSTER_OFFSET);
      const executingPool = getExecutingPoolAccAddress(ARCIUM_CLUSTER_OFFSET);
      const computationAccount = getComputationAccAddress(
        ARCIUM_CLUSTER_OFFSET,
        computationOffset
      );
      const poolAccount = new PublicKey(
        "G2sRWJvi3xoyh5k2gY49eG9L8YhAEWQPtNb1zb1GXTtC"
      );
      const clockAccount = new PublicKey(
        "7EbMUTLo5DjdzbN7s8BXeZwXzEwNQb1hScfRvWg8a6ot"
      );
      const { SystemProgram } = await import("@solana/web3.js");
      const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");
      const arciumProgram = new PublicKey(
        "Arcj82pX7HxYKLR92qvgZUAd7vGS1k4hQvAFcPATFdEQ"
      );

      const cts = encrypted.ciphertexts ?? [encrypted.ciphertext];

      await program.methods
        .queueHealthCheck(
          computationOffset,
          Array.from(cts[0]),
          Array.from(cts[1]),
          Array.from(cts[2]),
          Array.from(cts[3]),
          Array.from(encrypted.pubKey),
          encrypted.nonce
        )
        .accountsStrict({
          payer: walletPublicKey,
          pool: poolPDA,
          position: positionPDA,
          poolVault: poolVaultPDA,
          userTokenAccount,
          healthCheckState: healthCheckStatePDA,
          signPdaAccount,
          mxeAccount,
          mempoolAccount,
          executingPool,
          computationAccount,
          compDefAccount,
          clusterAccount,
          poolAccount,
          clockAccount,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
          arciumProgram,
        })
        .rpc({ commitment: "confirmed" });

      onSuccess("Health check queued. Awaiting MXE (10–30s)…");
      await waitForComputation(provider, computationOffset);
      setLastChecked(new Date());
      onRefresh();
      onSuccess("Health check complete. Status updated.");
    } catch (err: unknown) {
      console.error("Health check failed:", err);
      const msg =
        err instanceof Error ? err.message : String(err);
      onError(msg, msg.includes("rejected") ? "You can try again when ready." : "Please try again.");
    } finally {
      setIsChecking(false);
    }
  };

  const handleToggleAutoRepay = async () => {
    if (!position || !wallet.connected) return;
    setIsTogglingAutoRepay(true);
    try {
      const program = getLendingProgram(wallet, lendingPoolIdl as Idl);
      const [positionPDA] = getUserPositionPDA(walletPublicKey);
      const newEnabled = !autoRepayEnabled;
      const threshold = position.autoRepayThreshold ?? 13000; // HF 1.3 × 10000

      await program.methods
        .setAutoRepay(newEnabled, threshold)
        .accounts({
          user: walletPublicKey,
          position: positionPDA,
        })
        .rpc({ commitment: "confirmed" });

      onSuccess(
        newEnabled
          ? "Auto-Repay enabled. OpenClaw will prompt you to repay when HF drops."
          : "Auto-Repay disabled."
      );
      onRefresh();
    } catch (err: unknown) {
      console.error("Set auto-repay failed:", err);
      const msg = err instanceof Error ? err.message : String(err);
      onError(msg, msg.includes("rejected") ? "You can try again when ready." : "Please try again.");
    } finally {
      setIsTogglingAutoRepay(false);
    }
  };

  return (
    <div className="relative overflow-hidden bg-[var(--bg-glass)] backdrop-blur-xl border border-[var(--border-subtle)] rounded-2xl p-6 shadow-xl flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <div className="p-2 rounded-xl bg-[var(--arcium-teal-dim)] border border-[var(--border-accent)]">
          <Bot className="w-4 h-4 text-[var(--arcium-teal)]" />
        </div>
        <div>
          <h3 className="font-semibold text-[var(--text-primary)] text-sm">Auto-Repay</h3>
          <p className="text-[10px] text-[var(--text-muted)]">When tab is open</p>
        </div>
        <div className="ml-auto">
          <span className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--text-muted)]" />
            In-app
          </span>
        </div>
      </div>

      <div className="bg-[var(--bg-secondary)]/80 rounded-xl p-4 space-y-2 border border-[var(--border-subtle)]">
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider">Health</span>
          {position ? (
            <HealthStatusBadge tier={computeHealthTierFromPosition(position)} />
          ) : (
            <span className="text-[10px] text-[var(--text-muted)]">No position</span>
          )}
        </div>
        {lastChecked && (
          <p className="text-[10px] text-[var(--text-muted)]">
            Checked {lastChecked.toLocaleTimeString()}
          </p>
        )}
      </div>

      <button
        onClick={handleManualCheck}
        disabled={isChecking || !position || !poolState || !wallet.connected}
        className={clsx(
          "flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-medium transition-all border",
          isChecking || !position || !poolState || !wallet.connected
            ? "bg-transparent border-[var(--border-subtle)] text-[var(--text-muted)] cursor-not-allowed"
            : "bg-[var(--arcium-teal-dim)] border-[var(--border-accent)] text-[var(--arcium-teal)] hover:bg-[var(--arcium-teal)]/20"
        )}
      >
        {isChecking ? (
          <>
            <RefreshCw className="w-4 h-4 animate-spin" />
            Querying MXE…
          </>
        ) : (
          <>
            <Activity className="w-4 h-4" />
            Check Health Now
          </>
        )}
      </button>

      <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-[var(--text-primary)]">Auto-Repay</p>
            <p className="text-[10px] text-[var(--text-muted)]">Prompts when Danger/Critical</p>
          </div>
          <button
            onClick={handleToggleAutoRepay}
            disabled={isTogglingAutoRepay || !position || !wallet.connected}
            className={clsx(
              "relative w-11 h-6 rounded-full transition-colors",
              !position || !wallet.connected
                ? "bg-[var(--bg-tertiary)] cursor-not-allowed opacity-50"
                : autoRepayEnabled
                  ? "bg-[var(--arcium-teal)]"
                  : "bg-[var(--bg-tertiary)]"
            )}
          >
            <span
              className={clsx(
                "absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform",
                autoRepayEnabled ? "translate-x-5" : "translate-x-0"
              )}
            />
          </button>
        </div>

        {autoRepayEnabled && (
          <div className="bg-[var(--arcium-teal-dim)]/50 border border-[var(--border-accent)] rounded-xl p-3">
            <p className="text-[10px] text-[var(--text-muted)]">
              Repay prompt appears when health drops. Use &quot;Repay 20%&quot; to pre-fill. In-app only.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
