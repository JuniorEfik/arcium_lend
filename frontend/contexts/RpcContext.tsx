"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react";
import {
  getSolanaRpcUrls,
  getPrimaryRpcUrl,
  setRpcOverride,
  createSolanaFallbackFetch,
} from "@/lib/solana-rpc";

const RPC_STORAGE_KEY = "arciumlend-rpc-override";

interface RpcContextValue {
  /** Currently effective RPC URL */
  endpoint: string;
  /** All configured RPC URLs (for switcher options) */
  urls: string[];
  /** Select a specific RPC (index into urls) or null for "Auto" (first + fallback) */
  setSelectedIndex: (index: number | null) => void;
  /** Index of selected RPC, or null for Auto */
  selectedIndex: number | null;
}

const RpcContext = createContext<RpcContextValue | undefined>(undefined);

export function RpcProvider({ children }: { children: ReactNode }) {
  const urls = useMemo(() => getSolanaRpcUrls(), []);
  const [selectedIndex, setSelectedIndexState] = useState<number | null>(null);

  // Hydrate from localStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(RPC_STORAGE_KEY);
      if (raw === null) return;
      const idx = parseInt(raw, 10);
      if (idx >= 0 && idx < urls.length) {
        setSelectedIndexState(idx);
        setRpcOverride(urls[idx]);
      } else if (raw === "auto") {
        setRpcOverride(null);
        setSelectedIndexState(null);
      }
    } catch {
      // ignore
    }
  }, [urls]);

  const setSelectedIndex = useCallback(
    (index: number | null) => {
      if (index === null) {
        setRpcOverride(null);
        setSelectedIndexState(null);
        localStorage.setItem(RPC_STORAGE_KEY, "auto");
      } else if (index >= 0 && index < urls.length) {
        setRpcOverride(urls[index]);
        setSelectedIndexState(index);
        localStorage.setItem(RPC_STORAGE_KEY, String(index));
      }
    },
    [urls]
  );

  const endpoint = getPrimaryRpcUrl();

  const value: RpcContextValue = useMemo(
    () => ({
      endpoint,
      urls,
      setSelectedIndex,
      selectedIndex,
    }),
    [endpoint, urls, setSelectedIndex, selectedIndex]
  );

  return <RpcContext.Provider value={value}>{children}</RpcContext.Provider>;
}

export function useRpc(): RpcContextValue {
  const ctx = useContext(RpcContext);
  if (!ctx) throw new Error("useRpc must be used within RpcProvider");
  return ctx;
}
