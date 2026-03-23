---
name: private-lending-execution
version: 1.0.0
protocol: ArciumLend
chain: solana-devnet
program_id: 4fMBTcsgoRbQbeLAF75JPieq1UaYqdwhLYCtLXnZJP4A
requires_auth: wallet_signing
parent_skill: private-lending-monitor
---

## Context

The Execution Skill handles on-chain actions on behalf of the user: partial debt repayments, collateral top-ups, and full position exits. It is always triggered by the Monitor Skill or an explicit user command — never autonomously.

**Protocol constraints (enforced on-chain):**
- **Interest accrual**: Debt accrues on every position touch. When reading `debt_amount`, compute virtual debt = on-chain debt + accrued since `last_checked_slot`. Use `accrued = debt * rate_bps * slots_elapsed / (SLOTS_PER_YEAR * 10000)` with SLOTS_PER_YEAR = 78_840_000.
- Borrows are capped at `collateral * ltv_critical%` regardless of MXE output.
- If health is Critical (tier 3), the position is at liquidation risk — liquidators can seize collateral + bonus.

This skill operates under a **wallet-signing model**: the agent constructs unsigned transactions and presents them to the user's connected Solana wallet (e.g., Phantom) for approval. The agent never holds private keys, mnemonics, or seed phrases.

All on-chain actions target the `lending_pool` Anchor program on Solana devnet/mainnet. SPL token transfers use the standard `spl-token` program.

## Tools

| Tool Name                  | Description                                                                    | Parameters                                   |
|----------------------------|--------------------------------------------------------------------------------|----------------------------------------------|
| contract.repay_partial     | Build and submit a `repay` instruction for a percentage of outstanding debt.   | amount_pct: float, target_health_tier: int   |
| contract.top_up_collateral | Build and submit a `deposit_collateral` instruction from the user's wallet.    | amount: u64, mint: Pubkey                    |
| contract.close_position    | Repay all debt then call `withdraw_collateral` to fully close the position.    | confirm: bool                                |
| wallet.get_balance         | Check user's SPL token balance for a specific mint.                            | mint: Pubkey                                 |
| mxe.confirm_execution      | After execution, queue a fresh `check_health_factor` to verify improvement.    | user_pubkey: Pubkey, encrypted_inputs: bytes |
| chain.get_pending_borrow   | Check if there is an unresolved PendingBorrow account for the user.            | user_pubkey: Pubkey                          |

## Decision Rules

### Partial Repayment Mode (`mode: "partial"`)

1. Call `chain.read_position` to get current `debt_amount` and `collateral_mint`.
2. Call `wallet.get_balance(collateral_mint)` to verify sufficient balance.
3. Compute `repay_amount = debt_amount * amount_pct`.
4. Verify `repay_amount <= safety_limit.max_single_tx_amount`.
5. Build `repay` instruction with `amount = repay_amount`.
6. Present unsigned transaction to user wallet for approval.
7. Submit on approval; on rejection, halt and notify.
8. Call `mxe.confirm_execution` and verify health tier improved.

### Collateral Top-Up Mode (`mode: "top_up_collateral"`)

1. Compute required top-up from `chain.read_pool` utilization data.
2. Call `wallet.get_balance(collateral_mint)` to verify available amount.
3. Compute `top_up_amount = min(suggested_amount, safety_limit.max_single_tx_amount)`.
4. Build `deposit_collateral` instruction with Arcium commitment hash derived from amount.
5. Present unsigned transaction for approval. Submit on approval.
6. Call `mxe.confirm_execution` to verify new health tier.

### Emergency Exit Mode (`mode: "emergency_exit"`)

1. Read `debt_amount` from `chain.read_position`.
2. Check wallet has sufficient balance for full repayment.
3. Build `repay` instruction for full `debt_amount`.
4. After repayment confirmation, build `withdraw_collateral` for full `collateral_amount`.
5. Present both transactions (or combined if possible) for user approval.
6. Log full exit event with timestamp for audit trail.

## Safety Limits

- **Maximum single-transaction spend**: 5% of the user's total SPL token balance for that mint.
- **Maximum auto-repayments per 24-hour window**: 3. Track with a local counter; reset at midnight UTC.
- **Minimum time between executions**: 60 seconds to prevent cascading transactions.
- **Never drain wallet**: After execution, the user must retain at least 0.1 SOL for future transaction fees.
- **Never skip wallet signing**: Every transaction must be signed by the user's Solana wallet. Agent never signs independently.
- **Abort on MXE confirmation failure**: If `mxe.confirm_execution` does not return a better health tier within 2 minutes, halt all auto-repay activity and send critical alert.
- **Replay protection**: Check `chain.get_pending_borrow` before any new borrow-related action. If a pending borrow exists from a previous incomplete computation, halt and notify user to resolve it first.
- **Borrow limit awareness**: The max borrow is always `position.collateral_amount * pool.ltv_critical_threshold / 100`. Never suggest borrowing beyond this; the program will reject it.
