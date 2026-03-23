"use client";

import { HEALTH_TIERS } from "@/config/constants";
import clsx from "clsx";

interface Props {
  tier: number;
  showDescription?: boolean;
}

const colorMap = {
  emerald: "bg-emerald-500/10 border-emerald-500/20 text-emerald-300",
  yellow:  "bg-yellow-500/10 border-yellow-500/20 text-yellow-300",
  orange:  "bg-orange-500/10 border-orange-500/20 text-orange-300",
  red:     "bg-red-500/10 border-red-500/20 text-red-300",
} as const;

const dotMap = {
  emerald: "bg-emerald-400",
  yellow:  "bg-yellow-400",
  orange:  "bg-orange-400",
  red:     "bg-red-400 animate-pulse",
} as const;

export function HealthStatusBadge({ tier, showDescription = false }: Props) {
  const display = HEALTH_TIERS[tier as keyof typeof HEALTH_TIERS] ?? HEALTH_TIERS[0];
  const colorKey = display.color as keyof typeof colorMap;

  return (
    <div className="flex flex-col gap-1">
      <span
        className={clsx(
          "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium border",
          colorMap[colorKey]
        )}
      >
        <span className={clsx("w-1.5 h-1.5 rounded-full", dotMap[colorKey])} />
        {display.label}
      </span>
      {showDescription && (
        <span className="text-[10px] text-[var(--text-muted)]">{display.description}</span>
      )}
    </div>
  );
}
