"use client";

import { useState, useEffect } from "react";

/**
 * Renders children only after client mount. Prevents hydration mismatch
 * when children rely on browser APIs (wallet adapter, localStorage, etc.).
 */
export function ClientOnly({ children, fallback = null }: { children: React.ReactNode; fallback?: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <>{fallback}</>;
  return <>{children}</>;
}
