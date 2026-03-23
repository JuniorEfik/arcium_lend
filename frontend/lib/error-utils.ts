/**
 * Error message extraction and user-friendly suggestions for Solana/Anchor.
 */

/** True if the error is from the user rejecting the transaction in their wallet. */
export function isUserRejection(e: unknown): boolean {
  if (e && typeof e === "object") {
    const msg = getErrorMessage(e).toLowerCase();
    if (
      msg.includes("user rejected") ||
      msg.includes("user denied") ||
      msg.includes("rejected the request") ||
      msg.includes("transaction cancelled") ||
      msg.includes("transaction canceled")
    )
      return true;
  }
  return false;
}

export function getErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object") {
    const o = e as Record<string, unknown>;
    if (typeof o.message === "string") return o.message;
    if (
      o.error &&
      typeof o.error === "object" &&
      o.error !== null &&
      typeof (o.error as Record<string, unknown>).message === "string"
    ) {
      return (o.error as Record<string, unknown>).message as string;
    }
    if (typeof o.reason === "string") return o.reason;
    if (typeof o.shortMessage === "string") return o.shortMessage;
  }
  return String(e);
}

/** For tx errors: prefer message or reason. */
export function getActionErrorMessage(e: unknown): string {
  if (e instanceof Error) {
    const err = e as { reason?: string };
    if (typeof err.reason === "string") return err.reason;
    return e.message;
  }
  if (
    e &&
    typeof e === "object" &&
    "reason" in e &&
    typeof (e as { reason: string }).reason === "string"
  ) {
    return (e as { reason: string }).reason;
  }
  return String(e);
}

export function getErrorSuggestion(message: string): string {
  const m = message.toLowerCase();
  if (m.includes("borrow limit exceeded") || m.includes("borrow more than your collateral"))
    return "Reduce the borrow amount or add more collateral. Use the MAX button to see the maximum you can borrow.";
  if (m.includes("insufficient") || m.includes("balance"))
    return "Check your USDC and SOL balance.";
  if (m.includes("ltv") || m.includes("exceeded"))
    return "Reduce the borrow amount or add more collateral.";
  if (m.includes("insufficient liquidity"))
    return "The pool does not have enough USDC. Try a smaller amount.";
  if (m.includes("callback") && (m.includes("failed") || m.includes("did not execute")))
    return "Reduce the borrow amount or add more collateral. Use the MAX button to see the maximum you can borrow.";
  if (m.includes("account") && m.includes("not found"))
    return "Ensure the pool and position are initialized. Deposit collateral first.";
  if (m.includes("user rejected") || m.includes("cancelled"))
    return "You can try again when ready.";
  return "Please check the details and try again.";
}
