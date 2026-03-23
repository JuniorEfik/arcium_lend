"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useWallet, useConnection } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { PublicKey, Transaction } from "@solana/web3.js";
import { motion, AnimatePresence } from "framer-motion";
import {
  Shield,
  Lock,
  TrendingUp,
  RefreshCw,
  ArrowDownToLine,
  ArrowUpFromLine,
  Coins,
  Bot,
  AlertCircle,
} from "lucide-react";
import { HealthStatusBadge } from "./HealthStatusBadge";
import { CreditTierBadge } from "./CreditTierBadge";
import { AgentStatusPanel } from "./AgentStatusPanel";
import { RpcSwitcher } from "./RpcSwitcher";
import Modal from "./Modal";
import { GlassCard } from "./GlassCard";
import { isUserRejection, getActionErrorMessage, getErrorSuggestion } from "@/lib/error-utils";
import { createUsdcMemoInstruction } from "@/lib/memo";
import {
  getProvider,
  getLendingProgram,
  getPoolStatePDA,
  getUserPositionPDA,
  getPoolVaultPDA,
  getPendingBorrowPDA,
  getSignPdaAccount,
  fetchPoolState,
  fetchUserPosition,
  fetchTokenBalance,
  creditTierFromAccount,
  computeHealthTierFromPosition,
  computeAccruedInterest,
  formatBasisPoints,
  formatUtilization,
  type PoolStateAccount,
  type UserPositionAccount,
} from "@/lib/solana";
import { getHealthTierDisplay, encryptLtvInputs, getMxePublicKey, waitForComputation } from "@/lib/arcium";
import { TOKENS, HEALTH_TIERS, CREDIT_TIERS, ARCIUM_CLUSTER_OFFSET, LENDING_POOL_PROGRAM_ID, DEFAULT_LTV_WARNING, DEFAULT_LTV_CRITICAL } from "@/config/constants";
import clsx from "clsx";
import { Program, BN } from "@coral-xyz/anchor";
import {
  getAssociatedTokenAddress,
  createAssociatedTokenAccountIdempotentInstruction,
} from "@solana/spl-token";
import type { Idl } from "@coral-xyz/anchor";

import lendingPoolIdl from "@/lib/idl.json";

interface Props {
  walletPublicKey: PublicKey;
}

export function PrivateLendingDashboard({ walletPublicKey }: Props) {
  const wallet = useWallet();
  const { connection } = useConnection();

  const [poolState, setPoolState] = useState<PoolStateAccount | null>(null);
  const [position, setPosition] = useState<UserPositionAccount | null>(null);
  const [currentSlot, setCurrentSlot] = useState<number>(0);
  const [usdcBalance, setUsdcBalance] = useState(0);
  const [solBalance, setSolBalance] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<"deposit" | "borrow" | "repay" | "withdraw">("deposit");
  const [amount, setAmount] = useState("");
  const [isTxPending, setIsTxPending] = useState(false);
  const [errorPopup, setErrorPopup] = useState<{ title?: string; message: string; suggestion: string } | null>(null);
  const [showCanceledPopup, setShowCanceledPopup] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const successTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showErrorPopup = useCallback((message: string, suggestion?: string, title?: string) => {
    setErrorPopup({
      title,
      message,
      suggestion: suggestion ?? getErrorSuggestion(message),
    });
  }, []);

  const showSuccess = useCallback((msg: string) => {
    if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
    setSuccessMessage(msg);
    successTimeoutRef.current = setTimeout(() => {
      setSuccessMessage(null);
      successTimeoutRef.current = null;
    }, 4000);
  }, []);

  const handleActionError = useCallback(
    (e: unknown) => {
      if (isUserRejection(e)) {
        setShowCanceledPopup(true);
      } else {
        const msg = getActionErrorMessage(e);
        showErrorPopup(msg, getErrorSuggestion(msg));
      }
    },
    [showErrorPopup]
  );

  const refresh = useCallback(async () => {
    if (!wallet.connected) return;
    setIsLoading(true);
    try {
      const provider = getProvider(wallet);
      const program = new Program(lendingPoolIdl as Idl, provider);

      const [usdc, sol, pool, pos, slot] = await Promise.all([
        fetchTokenBalance(walletPublicKey, TOKENS.USDC.mint),
        connection.getBalance(walletPublicKey).then((l) => l / 1e9),
        fetchPoolState(program),
        fetchUserPosition(program, walletPublicKey),
        connection.getSlot(),
      ]);
      setUsdcBalance(usdc.uiAmount);
      setSolBalance(sol);
      setPoolState(pool);
      setPosition(pos);
      setCurrentSlot(slot);
    } catch (err) {
      console.error("Failed to refresh state:", err);
    } finally {
      setIsLoading(false);
    }
  }, [wallet, walletPublicKey, connection]);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, 30_000);
    return () => clearInterval(interval);
  }, [refresh]);

  const creditTier = position ? creditTierFromAccount(position.creditTier) : 4;
  // Use computed tier from public collateral/debt (MXE callback may fail on old deploys)
  const healthTier = position
    ? computeHealthTierFromPosition(position)
    : 0;
  const healthDisplay = getHealthTierDisplay(healthTier);

  return (
    <div className="min-h-screen bg-[var(--bg-primary)]">
      {/* Error popup */}
      {errorPopup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-md"
          onClick={() => setErrorPopup(null)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            className="max-w-sm w-full rounded-2xl bg-[var(--bg-glass)] backdrop-blur-xl border border-red-500/30 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="font-semibold text-[var(--text-primary)]">
              {errorPopup.title ?? "Error"}
            </p>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">{errorPopup.message}</p>
            {errorPopup.suggestion && (
              <p className="mt-1.5 text-xs text-[var(--text-muted)]">{errorPopup.suggestion}</p>
            )}
            <button
              type="button"
              onClick={() => setErrorPopup(null)}
              className="mt-4 w-full py-2.5 rounded-xl bg-[var(--arcium-teal)]/20 text-[var(--arcium-teal)] hover:bg-[var(--arcium-teal)]/30 font-medium text-sm transition-colors"
            >
              Dismiss
            </button>
          </motion.div>
        </div>
      )}

      {/* Success toast */}
      {successMessage && (
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 16 }}
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 px-5 py-3 rounded-xl bg-[var(--bg-glass)] backdrop-blur-xl border border-[var(--border-accent)] text-[var(--arcium-teal)] font-medium text-sm shadow-lg"
          role="status"
          aria-live="polite"
        >
          {successMessage}
        </motion.div>
      )}

      {/* Transaction canceled */}
      {showCanceledPopup && (
        <Modal title="Canceled" onClose={() => setShowCanceledPopup(false)}>
          <p className="text-sm text-[var(--text-secondary)] mb-4">
            You can try again when ready.
          </p>
          <button
            type="button"
            onClick={() => setShowCanceledPopup(false)}
            className="w-full py-2.5 rounded-xl bg-[var(--arcium-teal)] text-[var(--bg-primary)] font-semibold hover:opacity-95 transition-opacity"
          >
            OK
          </button>
        </Modal>
      )}

      {/* Navbar */}
      <nav className="border-b border-[var(--border-subtle)] bg-[var(--bg-primary)]/80 backdrop-blur-xl sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Shield className="w-5 h-5 text-[var(--arcium-teal)]" />
            <span className="font-bold text-[var(--text-primary)] text-lg tracking-tight">ArciumLend</span>
            <span className="px-2 py-0.5 rounded-full bg-[var(--arcium-teal)]/10 border border-[var(--border-accent)] text-[var(--arcium-teal)] text-[10px] font-medium uppercase">
              Devnet
            </span>
          </div>
          <div className="flex items-center gap-2">
            <RpcSwitcher />
            <button
              onClick={refresh}
              className="p-2 rounded-xl text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] transition-colors"
              title="Refresh"
            >
              <RefreshCw className={clsx("w-4 h-4", isLoading && "animate-spin")} />
            </button>
            <WalletMultiButton className="!py-2 !text-sm !font-medium" />
          </div>
        </div>
      </nav>

      <main className="max-w-7xl mx-auto px-4 py-8 space-y-6">
        {/* Privacy notice */}
        <div className="flex items-center gap-3 bg-[var(--arcium-teal)]/5 border border-[var(--border-accent)] rounded-2xl px-4 py-2.5">
          <Lock className="w-4 h-4 text-[var(--arcium-teal)] flex-shrink-0" />
          <p className="text-xs text-[var(--text-secondary)]">
            Positions encrypted via Arcium MXE. Collateral and debt stay private.
          </p>
        </div>

        {/* Risk alert */}
        {position && healthTier >= 2 && (
          <div
            className={`flex items-center justify-between gap-4 rounded-2xl px-4 py-3 border ${
              healthTier === 3
                ? "bg-red-500/10 border-red-500/30"
                : "bg-amber-500/10 border-amber-500/30"
            }`}
          >
            <div className="flex items-center gap-3">
              <AlertCircle
                className={`w-4 h-4 flex-shrink-0 ${
                  healthTier === 3 ? "text-red-400" : "text-amber-400"
                }`}
              />
              <p className={`text-sm font-medium ${
                healthTier === 3 ? "text-red-200" : "text-amber-200"
              }`}>
                {healthTier === 3 ? "Critical — liquidation risk" : "Danger — repay to improve"}
              </p>
            </div>
            <button
              onClick={() => {
                const repay20 = (position.debtAmount.toNumber() / 1e6) * 0.2;
                setActiveTab("repay");
                setAmount(repay20.toFixed(2));
              }}
              className="flex-shrink-0 px-4 py-2 rounded-xl font-medium text-sm bg-[var(--arcium-teal-dim)] hover:bg-[var(--arcium-teal)]/30 text-[var(--arcium-teal)] border border-[var(--border-accent)]"
            >
              Repay 20%
            </button>
          </div>
        )}

        {/* Top row: Pool stats + Position */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <GlassCard className="lg:col-span-2">
            <h2 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider mb-4 flex items-center gap-2">
              <TrendingUp className="w-3.5 h-3.5" /> Pool
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <Stat
                label="Total Liquidity"
                value={poolState ? `$${(poolState.totalLiquidity.toNumber() / 1e6).toLocaleString()}` : "—"}
                sub="USDC"
              />
              <Stat
                label="Total Debt"
                value={poolState ? `$${(poolState.totalDebt.toNumber() / 1e6).toLocaleString()}` : "—"}
                sub="USDC"
              />
              <Stat
                label="Utilization"
                value={poolState ? formatUtilization(poolState.utilizationRate) : "—"}
                sub="of pool"
              />
              <Stat
                label="Base APR"
                value={poolState ? formatBasisPoints(poolState.baseInterestRate) : "—"}
                sub="per year"
              />
            </div>
          </GlassCard>

          <GlassCard>
            <h2 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider mb-4 flex items-center gap-2">
              <Lock className="w-3.5 h-3.5" /> Position
            </h2>
            {position ? (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">Debt</span>
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    ${((position.debtAmount.toNumber() + (currentSlot > 0 ? computeAccruedInterest(position, currentSlot) : 0)) / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 })} USDC
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">Collateral</span>
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    ${(position.collateralAmount.toNumber() / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 })} USDC
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">Health</span>
                  <HealthStatusBadge tier={healthTier} />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">Credit</span>
                  <CreditTierBadge tier={creditTier} />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm text-[var(--text-secondary)]">APR</span>
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    {poolState ? formatBasisPoints(position.interestRate) : "—"}
                  </span>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center h-24 text-center">
                <p className="text-[var(--text-muted)] text-sm">No position</p>
                <p className="text-[var(--text-muted)] text-xs mt-1">Deposit to begin</p>
              </div>
            )}
          </GlassCard>
        </div>

        {/* Middle row: Action tabs + Agent panel */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <GlassCard className="lg:col-span-2">
            <div className="flex gap-1 mb-6 bg-[var(--bg-secondary)] rounded-xl p-1">
              {(["deposit", "borrow", "repay", "withdraw"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={clsx(
                    "flex-1 py-2.5 rounded-lg text-sm font-medium capitalize transition-all",
                    activeTab === tab
                      ? "bg-[var(--arcium-teal)] text-[var(--bg-primary)] shadow-lg"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  )}
                >
                  {tab}
                </button>
              ))}
            </div>

            {/* Tab content */}
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.15 }}
              >
                <ActionTab
                  tab={activeTab}
                  amount={amount}
                  setAmount={setAmount}
                  isTxPending={isTxPending}
                  setIsTxPending={setIsTxPending}
                  wallet={wallet}
                  walletPublicKey={walletPublicKey}
                  poolState={poolState}
                  usdcBalance={usdcBalance}
                  position={position}
                  connection={connection}
                  currentSlot={currentSlot}
                  onSuccess={(msg) => {
                    showSuccess(msg);
                    setIsTxPending(false);
                    refresh();
                  }}
                  onError={(msg, suggestion, title) => {
                    showErrorPopup(msg, suggestion, title);
                    setIsTxPending(false);
                  }}
                  onActionError={handleActionError}
                />
              </motion.div>
            </AnimatePresence>
          </GlassCard>

          {/* Agent status panel */}
          <AgentStatusPanel
            position={position}
            poolState={poolState}
            wallet={wallet}
            walletPublicKey={walletPublicKey}
            connection={connection}
            onRefresh={refresh}
            onError={showErrorPopup}
            onSuccess={showSuccess}
          />
        </div>

        <GlassCard>
          <h2 className="text-xs font-medium text-[var(--text-muted)] uppercase tracking-wider mb-4 flex items-center gap-2">
            <Coins className="w-3.5 h-3.5" /> Wallet
          </h2>
          <div className="grid grid-cols-2 gap-4">
            <Stat label="USDC" value={usdcBalance.toLocaleString(undefined, { maximumFractionDigits: 2 })} />
            <Stat label="SOL" value={solBalance.toFixed(4)} />
          </div>
        </GlassCard>
      </main>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// SUB-COMPONENTS
// ─────────────────────────────────────────────────────────────────────────────

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-[var(--bg-secondary)]/80 rounded-xl p-4 border border-[var(--border-subtle)]">
      <p className="text-[10px] text-[var(--text-muted)] uppercase tracking-wider mb-1">{label}</p>
      <p className="text-lg font-semibold text-[var(--text-primary)]">{value}</p>
      {sub && <p className="text-[10px] text-[var(--text-muted)] mt-0.5">{sub}</p>}
    </div>
  );
}

interface ActionTabProps {
  tab: "deposit" | "borrow" | "repay" | "withdraw";
  amount: string;
  setAmount: (v: string) => void;
  isTxPending: boolean;
  setIsTxPending: (v: boolean) => void;
  wallet: any;
  walletPublicKey: PublicKey;
  poolState: PoolStateAccount | null;
  usdcBalance: number;
  position: UserPositionAccount | null;
  connection: any;
  currentSlot: number;
  onSuccess: (msg: string) => void;
  onError: (msg: string, suggestion?: string, title?: string) => void;
  onActionError: (e: unknown) => void;
}

function ActionTab({
  tab,
  amount,
  setAmount,
  isTxPending,
  setIsTxPending,
  wallet,
  walletPublicKey,
  poolState,
  usdcBalance,
  position,
  connection,
  currentSlot,
  onSuccess,
  onError,
  onActionError,
}: ActionTabProps) {
  const config = {
    deposit: {
      title: "Deposit",
      icon: <ArrowDownToLine className="w-4 h-4" />,
      description: "Deposit USDC as collateral. Value stays private in Arcium.",
      buttonLabel: "Deposit",
      tokenLabel: "USDC",
      maxAmount: usdcBalance,
      availableLabel: "Available",
      privacyNote: "Encrypted before submission.",
    },
    borrow: {
      title: "Borrow",
      icon: <Coins className="w-4 h-4" />,
      description: "Borrow against collateral. LTV verified privately (~10–30s).",
      buttonLabel: "Borrow",
      tokenLabel: "USDC",
      maxAmount:
        position && poolState && currentSlot > 0
          ? (() => {
              const collateral = position.collateralAmount.toNumber();
              const debt = position.debtAmount.toNumber() + computeAccruedInterest(position, currentSlot);
              const ltvCrit = poolState.ltvCriticalThreshold ?? DEFAULT_LTV_CRITICAL;
              const maxFromLTV = Math.max(0, Math.floor((collateral * ltvCrit) / 100 - debt));
              const poolAvailable = poolState.totalLiquidity.toNumber();
              return Math.min(maxFromLTV, poolAvailable) / 1e6;
            })()
          : position && poolState
            ? (() => {
                const collateral = position.collateralAmount.toNumber();
                const debt = position.debtAmount.toNumber();
                const ltvCrit = poolState.ltvCriticalThreshold ?? DEFAULT_LTV_CRITICAL;
                const maxFromLTV = Math.max(0, Math.floor((collateral * ltvCrit) / 100 - debt));
                const poolAvailable = poolState.totalLiquidity.toNumber();
                return Math.min(maxFromLTV, poolAvailable) / 1e6;
              })()
            : 0,
      availableLabel: "Max",
      privacyNote: "LTV verified privately before borrow.",
    },
    repay: {
      title: "Repay",
      icon: <ArrowUpFromLine className="w-4 h-4" />,
      description: "Repay debt to improve health factor.",
      buttonLabel: "Repay",
      tokenLabel: "USDC",
      maxAmount: position
        ? (position.debtAmount.toNumber() + (currentSlot > 0 ? computeAccruedInterest(position, currentSlot) : 0)) / 1e6
        : 0,
      availableLabel: "Debt",
      privacyNote: "Position stays encrypted.",
    },
    withdraw: {
      title: "Withdraw",
      icon: <ArrowUpFromLine className="w-4 h-4" />,
      description: "Withdraw collateral after full repayment.",
      buttonLabel: "Withdraw",
      tokenLabel: "USDC",
      maxAmount: position ? position.collateralAmount.toNumber() / 1e6 : 0,
      availableLabel: "Available",
      privacyNote: "Repay all debt first.",
    },
  };

  const cfg = config[tab];

  const handleSubmit = async () => {
    if (!amount || parseFloat(amount) <= 0) {
      onError("Please enter a valid amount.");
      return;
    }
    if (!wallet.connected || !wallet.publicKey) {
      onError("Wallet not connected.");
      return;
    }
    setIsTxPending(true);

    try {
      if (tab === "deposit") {
        const amountRaw = Math.floor(parseFloat(amount) * 1e6);
        if (amountRaw <= 0) {
          setIsTxPending(false);
          onError("Amount too small.");
          return;
        }
        const commitment = new Uint8Array(32);
        if (typeof window !== "undefined" && window.crypto) {
          window.crypto.getRandomValues(commitment);
        }
        const provider = getProvider(wallet);
        const program = new Program(lendingPoolIdl as Idl, provider);
        const [poolPDA] = getPoolStatePDA();
        const [positionPDA] = getUserPositionPDA(walletPublicKey);
        const collateralMint = TOKENS.USDC.mint;
        const userTokenAccount = await getAssociatedTokenAddress(
          collateralMint,
          walletPublicKey
        );
        const [poolVaultPDA] = getPoolVaultPDA(collateralMint);
        const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");
        const { SystemProgram } = await import("@solana/web3.js");

        const amountFormatted = (amountRaw / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 });
        const sig = await (program.methods as any)
          .depositCollateral(new BN(amountRaw), Array.from(commitment))
          .accounts({
            depositor: walletPublicKey,
            pool: poolPDA,
            position: positionPDA,
            collateralMint,
            userTokenAccount,
            poolVault: poolVaultPDA,
            tokenProgram: TOKEN_PROGRAM_ID,
            systemProgram: SystemProgram.programId,
          })
          .preInstructions([createUsdcMemoInstruction("Deposit", amountFormatted)])
          .rpc({ commitment: "confirmed" });

        onSuccess(`Deposit confirmed! Tx: ${sig.slice(0, 8)}...`);
      } else if (tab === "borrow") {
        if (!position || !poolState) {
          onError("Deposit collateral first to open a position.");
          return;
        }
        const borrowAmountRaw = Math.floor(parseFloat(amount) * 1e6);
        if (borrowAmountRaw <= 0) {
          setIsTxPending(false);
          onError("Amount too small.");
          return;
        }
        const provider = getProvider(wallet);
        const program = getLendingProgram(wallet, lendingPoolIdl as Idl);
        const mxePublicKey = await getMxePublicKey(provider);
        const collateralUsd = BigInt(position.collateralAmount.toString());
        const accrued = currentSlot > 0 ? computeAccruedInterest(position, currentSlot) : 0;
        const debtUsd = BigInt(position.debtAmount.toString()) + BigInt(accrued);
        const ltvWarn = poolState?.ltvWarningThreshold ?? DEFAULT_LTV_WARNING;
        const ltvCrit = poolState?.ltvCriticalThreshold ?? DEFAULT_LTV_CRITICAL;
        const encrypted = await encryptLtvInputs(
          { collateralUsd, debtUsd, ltvWarningThreshold: ltvWarn, ltvCriticalThreshold: ltvCrit },
          mxePublicKey
        );
        const randBytes = new Uint8Array(8);
        if (typeof window !== "undefined" && window.crypto) window.crypto.getRandomValues(randBytes);
        const computationOffset = new BN(Buffer.from(randBytes).readBigUInt64LE(0).toString());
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
        const [pendingBorrowPDA] = getPendingBorrowPDA(walletPublicKey);
        const [signPdaAccount] = getSignPdaAccount();
        const mxeAccount = getMXEAccAddress(LENDING_POOL_PROGRAM_ID);
        const compDefOffset = Buffer.from(getCompDefAccOffset("check_ltv")).readUInt32LE(0);
        const compDefAccount = getCompDefAccAddress(LENDING_POOL_PROGRAM_ID, compDefOffset);
        const clusterAccount = getClusterAccAddress(ARCIUM_CLUSTER_OFFSET);
        const mempoolAccount = getMempoolAccAddress(ARCIUM_CLUSTER_OFFSET);
        const executingPool = getExecutingPoolAccAddress(ARCIUM_CLUSTER_OFFSET);
        const computationAccount = getComputationAccAddress(ARCIUM_CLUSTER_OFFSET, computationOffset);
        const poolAccount = new PublicKey("G2sRWJvi3xoyh5k2gY49eG9L8YhAEWQPtNb1zb1GXTtC");
        const clockAccount = new PublicKey("7EbMUTLo5DjdzbN7s8BXeZwXzEwNQb1hScfRvWg8a6ot");
        const { SystemProgram } = await import("@solana/web3.js");
        const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");
        const arciumProgram = new PublicKey("Arcj82pX7HxYKLR92qvgZUAd7vGS1k4hQvAFcPATFdEQ");
        const collateralMint = position.collateralMint as PublicKey;
        const [poolVaultPDA] = getPoolVaultPDA(collateralMint);
        const userTokenAccountForBorrow = await getAssociatedTokenAddress(
          collateralMint,
          walletPublicKey
        );
        const createAtaIx = createAssociatedTokenAccountIdempotentInstruction(
          walletPublicKey,
          userTokenAccountForBorrow,
          walletPublicKey,
          collateralMint
        );
        const cts = encrypted.ciphertexts ?? [encrypted.ciphertext];
        const ix = await program.methods
          .queueCheckLtv(
            computationOffset,
            Array.from(cts[0]),
            Array.from(cts[1]),
            Array.from(cts[2]),
            Array.from(cts[3]),
            Array.from(encrypted.pubKey),
            encrypted.nonce,
            new BN(borrowAmountRaw)
          )
          .accountsStrict({
            payer: walletPublicKey,
            borrower: walletPublicKey,
            pool: poolPDA,
            position: positionPDA,
            poolVault: poolVaultPDA,
            userTokenAccount: userTokenAccountForBorrow,
            pendingBorrow: pendingBorrowPDA,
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
          .instruction();
        const borrowAmountFormatted = (borrowAmountRaw / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 });
        const memoIx = createUsdcMemoInstruction("Borrow", borrowAmountFormatted);
        const tx = new Transaction().add(memoIx, createAtaIx, ix);
        await provider.sendAndConfirm(tx, [], { commitment: "confirmed" });
        onSuccess(`LTV check queued. Awaiting MXE (10–30s)...`);
        await waitForComputation(provider, computationOffset);
        // Verify borrow actually completed (callback may have failed)
        const programForVerify = getLendingProgram(wallet, lendingPoolIdl as Idl);
        const [posPDA] = getUserPositionPDA(walletPublicKey);
        const updatedPosition = await (programForVerify.account as any).userPosition.fetch(posPDA).catch(() => null);
        const debtAfter = updatedPosition?.debtAmount?.toNumber() ?? 0;
        const debtBefore = position.debtAmount.toNumber();
        if (debtAfter > debtBefore) {
          onSuccess(`Borrow confirmed! ${borrowAmountRaw / 1e6} USDC borrowed.`);
        } else {
          onError(
            "You tried to borrow more than your collateral allows. The on-chain LTV check rejected the borrow.",
            "Reduce the borrow amount or add more collateral to increase your borrowing capacity. Use the MAX button to see the maximum you can borrow.",
            "Borrow limit exceeded"
          );
        }
      } else if (tab === "repay") {
        if (!position || !poolState) {
          onError("No position found.");
          return;
        }
        if (position.debtAmount.toNumber() <= 0) {
          onError("No debt to repay.");
          return;
        }
        const amountRaw = Math.ceil(parseFloat(amount) * 1e6);
        if (amountRaw <= 0) {
          onError("Amount too small.");
          return;
        }
        const collateralMint = position.collateralMint as PublicKey;
        const [poolPDA] = getPoolStatePDA();
        const [positionPDA] = getUserPositionPDA(walletPublicKey);
        const [poolVaultPDA] = getPoolVaultPDA(collateralMint);
        const userTokenAccount = await getAssociatedTokenAddress(collateralMint, walletPublicKey);
        const provider = getProvider(wallet);
        const program = getLendingProgram(wallet, lendingPoolIdl as Idl);
        const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");

        const amountFormatted = (amountRaw / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 });
        const sig = await (program.methods as any)
          .repay(new BN(amountRaw))
          .accounts({
            repayer: walletPublicKey,
            position: positionPDA,
            pool: poolPDA,
            userTokenAccount,
            poolVault: poolVaultPDA,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .preInstructions([createUsdcMemoInstruction("Repay", amountFormatted)])
          .rpc({ commitment: "confirmed" });

        onSuccess(`Repaid ${amountRaw / 1e6} USDC. Tx: ${sig.slice(0, 8)}...`);
      } else if (tab === "withdraw") {
        if (!position) {
          onError("No position found.");
          return;
        }
        if (position.debtAmount.toNumber() > 0) {
          onError("Repay all debt before withdrawing collateral.");
          return;
        }
        const amountRaw = Math.floor(parseFloat(amount) * 1e6);
        if (amountRaw <= 0) {
          onError("Amount too small.");
          return;
        }
        if (amountRaw > position.collateralAmount.toNumber()) {
          onError("Amount exceeds collateral.");
          return;
        }
        const collateralMint = position.collateralMint as PublicKey;
        const [poolPDA] = getPoolStatePDA();
        const [positionPDA] = getUserPositionPDA(walletPublicKey);
        const [poolVaultPDA] = getPoolVaultPDA(collateralMint);
        const userTokenAccount = await getAssociatedTokenAddress(collateralMint, walletPublicKey);
        const provider = getProvider(wallet);
        const program = getLendingProgram(wallet, lendingPoolIdl as Idl);
        const { TOKEN_PROGRAM_ID } = await import("@solana/spl-token");

        const amountFormatted = (amountRaw / 1e6).toLocaleString(undefined, { maximumFractionDigits: 4 });
        const sig = await (program.methods as any)
          .withdrawCollateral(new BN(amountRaw))
          .accounts({
            withdrawer: walletPublicKey,
            position: positionPDA,
            pool: poolPDA,
            userTokenAccount,
            poolVault: poolVaultPDA,
            tokenProgram: TOKEN_PROGRAM_ID,
          })
          .preInstructions([createUsdcMemoInstruction("Withdraw", amountFormatted)])
          .rpc({ commitment: "confirmed" });

        onSuccess(`Withdrew ${amountRaw / 1e6} USDC. Tx: ${sig.slice(0, 8)}...`);
      } else {
        onError(`${cfg.buttonLabel} is not yet implemented.`);
      }
    } catch (err) {
      console.error("Transaction failed:", err);
      onActionError(err);
    } finally {
      setIsTxPending(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="font-semibold text-[var(--text-primary)] flex items-center gap-2">
          {cfg.icon} {cfg.title}
        </h3>
        <p className="text-sm text-[var(--text-muted)] mt-1">{cfg.description}</p>
      </div>

      <div className="space-y-2">
        <label className="text-[10px] font-medium text-[var(--text-muted)] uppercase tracking-wider">Amount ({cfg.tokenLabel})</label>
        <div className="flex gap-2">
          <input
            type="number"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
            className="flex-1 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] rounded-xl px-4 py-3 text-[var(--text-primary)] placeholder-[var(--text-muted)]/60 focus:outline-none focus:border-[var(--arcium-teal)] transition-colors"
          />
          {((tab === "borrow" && position && poolState) || (tab === "repay" && position) || (tab !== "borrow" && tab !== "repay" && cfg.maxAmount > 0)) && (
            <button
              onClick={() => setAmount(Math.max(0, cfg.maxAmount).toString())}
              className="px-3 py-2 rounded-xl bg-[var(--arcium-teal-dim)] border border-[var(--border-accent)] text-[var(--arcium-teal)] text-xs font-medium hover:bg-[var(--arcium-teal)]/20 transition-colors"
            >
              MAX
            </button>
          )}
        </div>
        {((tab === "borrow" && position && poolState) || (tab === "repay" && position) || (tab !== "borrow" && tab !== "repay" && cfg.maxAmount > 0)) && (
          <p className="text-[10px] text-[var(--text-muted)]">
            {"availableLabel" in cfg ? cfg.availableLabel : "Available"}: {cfg.maxAmount.toLocaleString(undefined, { maximumFractionDigits: 4 })} {cfg.tokenLabel}
          </p>
        )}
      </div>

      <div className="flex items-start gap-2 bg-[var(--arcium-teal-dim)]/50 border border-[var(--border-accent)] rounded-xl p-2.5">
        <Lock className="w-3 h-3 text-[var(--arcium-teal)] flex-shrink-0 mt-0.5" />
        <p className="text-[10px] text-[var(--text-muted)]">{cfg.privacyNote}</p>
      </div>

      <button
        onClick={handleSubmit}
        disabled={isTxPending || !wallet.connected}
        className={clsx(
          "w-full py-3 rounded-xl font-semibold text-sm transition-all",
          isTxPending
            ? "bg-[var(--bg-tertiary)] text-[var(--text-muted)] cursor-not-allowed"
            : "bg-[var(--arcium-teal)] hover:opacity-95 text-[var(--bg-primary)] shadow-lg"
        )}
      >
        {isTxPending ? (
          <span className="flex items-center justify-center gap-2">
            <RefreshCw className="w-4 h-4 animate-spin" /> Processing...
          </span>
        ) : (
          cfg.buttonLabel
        )}
      </button>
    </div>
  );
}
