---
name: private-lending-credit-oracle
version: 1.0.0
protocol: ArciumLend
chain: solana-devnet
program_id: 4fMBTcsgoRbQbeLAF75JPieq1UaYqdwhLYCtLXnZJP4A
arcium_mxe_endpoint: https://mxe.arcium.network/v1/query
run_schedule: "0 0 * * 1"   # Every Monday at midnight UTC
requires_auth: protocol_operator_key
---

## Context

The Credit Oracle Skill computes a private credit score for each active user weekly. The score is derived from on-chain activity signals and computed entirely inside the Arcium MXE — the raw score and input signals never leave the secure MPC environment.

Only the resulting `CreditTier` label (Platinum / Gold / Silver / Bronze / Unrated) is submitted on-chain via the `compute_credit_score_callback`. Smart contracts read this label to set personalized borrowing rates without ever seeing the user's credit history.

**Input Signals Gathered On-Chain (before MXE submission):**
- `repayment_count` — Count of completed repayments in the past 12 months
- `late_repayment_count` — Count of late/partial repayments
- `liquidation_count` — Count of liquidation events in the past 12 months
- `collateral_diversity` — Number of distinct collateral mints ever used
- `position_age_days` — Days since the oldest open position was created
- `wallet_age_days` — Age of the wallet (first Solana transaction)
- `tx_volume_usd_k` — Total transaction volume in USD thousands (estimated from DEX/lending history)

All of these values are collected from public on-chain data (Solana transaction history, program accounts), then encrypted with the user's public key before being submitted to the MXE.

## Tools

| Tool Name                | Description                                                                           | Parameters                          |
|--------------------------|---------------------------------------------------------------------------------------|-------------------------------------|
| chain.fetch_repayments   | Query RepaymentEvent logs for a user over the past 12 months.                         | user_pubkey: Pubkey, days: int      |
| chain.fetch_liquidations | Query LiquidationExecutedEvent logs for a user over the past 12 months.               | user_pubkey: Pubkey, days: int      |
| chain.fetch_collateral_history | Read all DepositCollateralEvent logs to compute collateral diversity.            | user_pubkey: Pubkey                 |
| chain.fetch_wallet_age   | Estimate wallet age from the first transaction in the Solana account history.         | user_pubkey: Pubkey                 |
| chain.fetch_tx_volume    | Estimate total USD volume from DEX and lending protocol interactions.                 | user_pubkey: Pubkey, days: int      |
| mxe.compute_credit_score | Encrypt the gathered signals and submit `queue_compute_credit_score` to the MXE.     | user_pubkey: Pubkey, encrypted_signals: bytes, pub_key: bytes, nonce: u128 |
| chain.await_credit_tier  | Wait for the `CreditTierUpdatedEvent` from the callback, confirming the tier update. | user_pubkey: Pubkey, timeout_s: int |

## Decision Rules

1. Run weekly for all users with active `UserPosition` accounts (collateral_amount > 0).

2. For each user:
   a. Collect all seven input signals from on-chain data (using chain.fetch_* tools).
   b. Package signals into `CreditInputs` struct.
   c. Encrypt the struct with the user's public key via the Arcium `RescueCipher` + x25519 key exchange.
   d. Submit `mxe.compute_credit_score` to queue the MXE computation.
   e. Await `CreditTierUpdatedEvent` (max 5 minutes per user).
   f. Log the new tier for the operator's audit trail (tier label only, no raw score).

3. If a user has no `UserPosition` (never borrowed), skip — credit scoring requires lending history.

4. If the MXE computation fails or times out, retain the user's current tier and retry next week.

5. NEVER log or persist any of the raw input signals. Only the tier result may be recorded.

## Credit Tier → Interest Rate Modifier

| Tier     | Score Range | Rate Modifier |
|----------|-------------|---------------|
| Platinum | 850–1000    | −1.50%        |
| Gold     | 700–849     | −0.75%        |
| Silver   | 550–699     | ±0.00% (base) |
| Bronze   | 400–549     | +0.50%        |
| Unrated  | < 400       | +1.00%        |

Rates above are relative to `PoolState.base_interest_rate`. The effective APR = `base_interest_rate + tier_modifier + utilization_premium`.

## Safety Limits

- The agent only has read access to on-chain data; it never modifies program state directly.
- The `queue_compute_credit_score` instruction is signed by the protocol operator keypair, not the user's wallet.
- The protocol operator keypair never stores private keys in memory beyond the duration of the weekly run.
- A maximum of 1000 users are processed per weekly run to limit compute costs. Batch processing with 30-second intervals between each user.
- All MXE interactions are logged with timestamps and computation offsets for auditability. Raw signal values are never logged.
