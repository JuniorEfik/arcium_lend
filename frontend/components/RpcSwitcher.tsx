"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronDown, Radio, Wifi } from "lucide-react";
import clsx from "clsx";
import { useRpc } from "@/contexts/RpcContext";

function getProviderName(url: string): string {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "");
    if (host.includes("helius")) return "Helius";
    if (host.includes("alchemy")) return "Alchemy";
    if (host.includes("quicknode")) return "QuickNode";
    if (host.includes("zan.top")) return "Zan";
    if (host.includes("lavanet")) return "Lava";
    if (host.includes("publicnode")) return "PublicNode";
    if (host.includes("devnet.solana")) return "Solana Devnet";
    if (host.includes("mainnet.solana") || host.includes("api.mainnet")) return "Solana Mainnet";
    return host.slice(0, 16) + (host.length > 16 ? "…" : "");
  } catch {
    return url.slice(0, 20) + (url.length > 20 ? "…" : "");
  }
}

function labelUrl(url: string, urls: string[]): string {
  const provider = getProviderName(url);
  if (provider === "Alchemy") {
    const alchemyUrls = urls.filter((u) => getProviderName(u) === "Alchemy");
    const n = alchemyUrls.indexOf(url) + 1;
    return n > 0 ? `Alchemy ${n}` : "Alchemy";
  }
  return provider;
}

export function RpcSwitcher() {
  const { endpoint, urls, setSelectedIndex, selectedIndex } = useRpc();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    if (open) {
      document.addEventListener("click", onClickOutside);
      return () => document.removeEventListener("click", onClickOutside);
    }
  }, [open]);

  if (urls.length === 0) return null;

  const currentLabel =
    selectedIndex === null ? "Auto" : labelUrl(urls[selectedIndex] ?? endpoint, urls);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 px-3 py-2 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)] transition-colors text-sm"
        title={`RPC: ${endpoint}`}
      >
        <Wifi className="w-4 h-4" />
        <span>{currentLabel}</span>
        <ChevronDown className={clsx("w-4 h-4 transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="absolute right-0 top-full mt-1 py-1 min-w-[200px] bg-[var(--bg-glass)] backdrop-blur border border-[var(--border-subtle)] rounded-xl shadow-xl z-50">
          <button
            type="button"
            onClick={() => {
              setSelectedIndex(null);
              setOpen(false);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--bg-secondary)] text-[var(--text-secondary)]"
          >
            {selectedIndex === null ? (
              <Radio className="w-4 h-4 text-[var(--arcium-teal)]" />
            ) : (
              <span className="w-4" />
            )}
            <span>Auto</span>
            <span className="text-[10px] text-[var(--text-muted)] ml-1">fallback</span>
          </button>
          {urls.map((url, i) => (
            <button
              key={url}
              type="button"
              onClick={() => {
                setSelectedIndex(i);
                setOpen(false);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm hover:bg-[var(--bg-secondary)] text-[var(--text-secondary)]"
              title={url}
            >
              {selectedIndex === i ? (
                <Radio className="w-4 h-4 text-[var(--arcium-teal)]" />
              ) : (
                <span className="w-4" />
              )}
              <span>{labelUrl(url, urls)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
