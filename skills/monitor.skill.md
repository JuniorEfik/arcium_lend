---
name: private-lending-monitor
version: 1.0.0
protocol: ArciumLend
chain: solana-devnet
program_id: 4fMBTcsgoRbQbeLAF75JPieq1UaYqdwhLYCtLXnZJP4A
arcium_mxe_endpoint: https://mxe.arcium.network/v1/query
check_interval_seconds: 30
requires_auth: encrypted_user_key
---

## Context

ArciumLend is a confidential lending protocol on Solana where user positions are encrypted inside an Arcium Multi-Party Execution Environment (MXE).

**Critical protocol behavior (updated):**
- **Interest accrual**: Debt grows over time based on `interest_rate` (basis points per annum). Accrual runs on every position touch (deposit, borrow, repay, health check, liquidate). `last_checked_slot` anchors elapsed time. Formula: `accrued = debt * rate_bps * slots_elapsed / (SLOTS_PER_YEAR * 10000)`. Positions can drift into Danger/Critical as interest compounds.
- **On-chain borrow limit**: Even if client sends fake collateral to MXE, the program enforces `debt_amount + borrow <= collateral_amount * ltv_critical%`. Users cannot borrow more than their on-chain collateral allows.
- **Liquidations**: Positions with LTV ≥ critical threshold (e.g. 85%) can be liquidated. Liquidators repay debt, seize collateral + bonus (e.g. 5%). Close factor: max 50% of debt per liquidation tx.
- **Health tiers**: 0=Healthy (LTV<67%), 1=Warning (67–91%), 2=Danger (≥91%), 3=Critical (liquidation risk).

The agent has read-only access to a user's position via two sources:
1. **On-chain events** — Subscribe to `HealthStatusUpdatedEvent` emitted by the `lending_pool` program after each `queue_health_check` callback.
2. **MXE Query API** — Call `mxe.check_health` to trigger a fresh health check (reuses check_ltv circuit with HF-style thresholds).

Position values (collateral USD, debt USD, raw health factor) are never decrypted in plaintext. The agent only receives comparison results (e.g., `health_tier = 2` meaning Danger). All sensitive comparisons occur inside the Arcium MXE.

The agent must never cache, log, or transmit raw position values. It must never store the user's x25519 private key — only the encrypted key bundle provided at registration.

## Tools

| Tool Name          | Description                                                                          | Parameters                                            |
|--------------------|--------------------------------------------------------------------------------------|-------------------------------------------------------|
| mxe.check_health   | Queue a `queue_health_check` instruction (uses check_ltv with ltv_warning=67, ltv_critical=91). Returns health_tier 0–3. | user_pubkey: Pubkey, encrypted_inputs: bytes (LtvInputs), pub_key: bytes, nonce: u128 |
| mxe.get_ltv_status | Queue a `check_ltv` computation on the Arcium MXE. Returns ltv_tier: 0\|1\|2.       | user_pubkey: Pubkey, encrypted_inputs: bytes, pub_key: bytes, nonce: u128 |
| chain.read_position| Read the UserPosition account for a given wallet. Returns public fields only.        | wallet: Pubkey                                        |
| chain.read_pool    | Read PoolState to get current utilization_rate and base_interest_rate.               | (none — singleton PDA)                                |
| notify.send_alert  | Send push notification or Telegram/Discord message to user.                          | user_id: string, message: string, severity: info\|warn\|critical |
| skill.trigger      | Invoke another OpenClaw skill.                                                        | skill_name: string, payload: object                   |

## Decision Rules

Evaluate the following rules after every `HealthStatusUpdatedEvent` or on each check interval (30 seconds):

- IF `health_tier == 1` (Warning, HF 1.3–1.5):
  → `notify.send_alert` with severity `warn`.
  → Do NOT trigger execution.

- IF `health_tier == 2` (Danger, HF 1.1–1.3):
  → `notify.send_alert` with severity `critical`.
  → IF `position.auto_repay_enabled == true`:
    → `skill.trigger("private-lending-execution", { mode: "partial", target_health_tier: 0, amount_pct: 0.20 })`

- IF `health_tier == 3` (Critical, HF < 1.1):
  → `notify.send_alert` with severity `critical`.
  → `skill.trigger("private-lending-execution", { mode: "emergency_exit" })`
  → Log incident for user review.

- IF `ltv_tier == 2` (Critical LTV) AND `position.auto_repay_enabled == true`:
  → `skill.trigger("private-lending-execution", { mode: "top_up_collateral" })`

- NEVER execute any transaction without a prior user-defined consent policy loaded from settings.
- NEVER trigger execution if the user's auto_repay_enabled flag is false.
- NEVER expose health_tier values or position data in notification messages beyond the tier name.

## Safety Limits

These rules are absolute and cannot be overridden:

- Maximum single-transaction spend: 5% of estimated collateral value (derived from SPL token balance, not USD).
- Maximum auto-repayments per 24-hour window: 3.
- Always verify `wallet.get_balance` before executing. Never attempt a transaction that would drain the user's full wallet.
- After every execution, call `mxe.check_health` and log the result. If the confirmation health_tier does not improve, halt and alert.
- All transactions must be signed by the user's connected Solana wallet (Phantom, Solflare, etc.). The agent never holds private keys or seeds.
- If the Arcium MXE query API returns an error or times out, default to SAFE (do not execute). Alert the user that monitoring is degraded.
