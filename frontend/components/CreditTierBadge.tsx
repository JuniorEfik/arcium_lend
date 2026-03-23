"use client";

import { CREDIT_TIERS } from "@/config/constants";
import clsx from "clsx";

interface Props {
  tier: number;
  showModifier?: boolean;
}

const colorMap = {
  violet: "bg-violet-500/10 border-violet-500/20 text-violet-300",
  yellow: "bg-yellow-500/10 border-yellow-500/20 text-yellow-300",
  slate:  "bg-slate-500/10 border-slate-500/20 text-slate-300",
  amber:  "bg-amber-500/10 border-amber-500/20 text-amber-300",
  gray:   "bg-gray-500/10 border-gray-500/20 text-gray-400",
} as const;

export function CreditTierBadge({ tier, showModifier = true }: Props) {
  const display = CREDIT_TIERS[tier as keyof typeof CREDIT_TIERS] ?? CREDIT_TIERS[4];
  const colorKey = display.color as keyof typeof colorMap;

  return (
    <div className="flex items-center gap-2">
      <span
        className={clsx(
          "inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium border",
          colorMap[colorKey]
        )}
      >
        {display.label}
      </span>
      {showModifier && (
        <span className="text-[10px] text-[var(--text-muted)]">{display.modifier}</span>
      )}
    </div>
  );
}
