"use client";

import { motion } from "framer-motion";

interface GlassCardProps {
  children: React.ReactNode;
  className?: string;
  noPadding?: boolean;
}

export function GlassCard({ children, className = "", noPadding }: GlassCardProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      className={`
        relative overflow-hidden
        bg-[var(--bg-glass)] backdrop-blur-xl
        border border-[var(--border-subtle)]
        rounded-2xl shadow-xl
        ${noPadding ? "" : "p-6"}
        ${className}
      `}
    >
      <div
        className="absolute inset-0 pointer-events-none opacity-50"
        style={{
          background: "radial-gradient(ellipse 80% 50% at 50% 0%, var(--arcium-teal-dim), transparent)",
        }}
      />
      <div className="relative z-10">{children}</div>
    </motion.div>
  );
}
