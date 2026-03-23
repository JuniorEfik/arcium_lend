"use client";

import { useMemo } from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import {
  PhantomWalletAdapter,
  SolflareWalletAdapter,
} from "@solana/wallet-adapter-wallets";
import { createSolanaFallbackFetch } from "@/lib/solana-rpc";
import { RpcProvider, useRpc } from "@/contexts/RpcContext";

// Import wallet adapter CSS
import "@solana/wallet-adapter-react-ui/styles.css";

function SolanaProvidersInner({ children }: { children: React.ReactNode }) {
  const { endpoint, urls, selectedIndex } = useRpc();
  const fetch = useMemo(
    () =>
      createSolanaFallbackFetch(
        selectedIndex !== null ? [endpoint] : urls.length > 1 ? urls : [endpoint]
      ),
    [endpoint, urls, selectedIndex]
  );

  const wallets = useMemo(
    () => [
      new PhantomWalletAdapter(),
      new SolflareWalletAdapter(),
    ],
    []
  );

  const ConnectionProviderTyped = ConnectionProvider as React.ComponentType<
    React.PropsWithChildren<{ endpoint: string; config: { commitment: string; fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> } }>
  >;

  return (
    <ConnectionProviderTyped
      key={endpoint}
      endpoint={endpoint}
      config={{ commitment: "confirmed", fetch }}
    >
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProviderTyped>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <RpcProvider>
      <SolanaProvidersInner>{children}</SolanaProvidersInner>
    </RpcProvider>
  );
}
