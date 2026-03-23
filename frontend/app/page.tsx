"use client";

import dynamic from "next/dynamic";
import { useWallet } from "@solana/wallet-adapter-react";
import { Shield, Lock } from "lucide-react";
import { GlassCard } from "@/components/GlassCard";
import { ClientOnly } from "@/components/ClientOnly";

const WalletMultiButton = dynamic(
  () =>
    import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

const PrivateLendingDashboard = dynamic(
  () => import("@/components/PrivateLendingDashboard").then((m) => ({ default: m.PrivateLendingDashboard })),
  { ssr: false, loading: () => <DashboardSkeleton /> }
);

function DashboardSkeleton() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-[var(--bg-primary)]">
      <div className="animate-pulse text-[var(--text-muted)] text-sm">Loading...</div>
    </div>
  );
}

function PageFallback() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[var(--bg-primary)] px-4">
      <div className="w-full max-w-lg h-96 rounded-2xl bg-[var(--bg-secondary)]/50 animate-pulse" />
    </div>
  );
}

export default function HomePage() {
  return (
    <ClientOnly fallback={<PageFallback />}>
      <HomePageContent />
    </ClientOnly>
  );
}

function HomePageContent() {
  const { connected, publicKey } = useWallet();

  if (!connected || !publicKey) {
    return <LandingPage />;
  }

  return <PrivateLendingDashboard walletPublicKey={publicKey} />;
}

function LandingPage() {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-[var(--bg-primary)] px-4">
      <div className="flex items-center gap-3 mb-8">
        <div className="p-3 rounded-2xl bg-[var(--arcium-teal-dim)] border border-[var(--border-accent)]">
          <Shield className="w-8 h-8 text-[var(--arcium-teal)]" />
        </div>
        <div>
          <h1 className="text-3xl font-bold text-[var(--text-primary)] tracking-tight">ArciumLend</h1>
          <p className="text-[var(--text-muted)] text-sm">Confidential DeFi · Solana × Arcium</p>
        </div>
      </div>

      <GlassCard className="w-full max-w-lg p-8 text-center">
        <div className="flex justify-center mb-6">
          <Lock className="w-12 h-12 text-[var(--arcium-teal)]" />
        </div>
        <h2 className="text-2xl font-semibold text-[var(--text-primary)] mb-3">
          Borrow &amp; lend with private positions
        </h2>
        <p className="text-[var(--text-muted)] mb-8 leading-relaxed">
          Collateral, debt, and health factor stay encrypted in Arcium&apos;s MPC.
          No one — not even the protocol — can see your values.
        </p>

        <div className="flex flex-wrap justify-center gap-2 mb-8">
          {[
            "Encrypted positions",
            "MEV-resistant",
            "Private credit",
            "OpenClaw auto-repay",
          ].map((f) => (
            <span
              key={f}
              className="px-3 py-1 rounded-full bg-[var(--arcium-teal-dim)] border border-[var(--border-accent)] text-[var(--text-secondary)] text-xs font-medium"
            >
              {f}
            </span>
          ))}
        </div>

        <WalletMultiButton className="!w-full !justify-center !py-3 !text-base !font-semibold" />
        <p className="mt-4 text-[10px] text-[var(--text-muted)]">
          Phantom, Solflare, and major Solana wallets
        </p>
      </GlassCard>

      <p className="mt-8 text-[10px] text-[var(--text-muted)]">
        Solana Devnet · Arcium MPC
      </p>
    </div>
  );
}
