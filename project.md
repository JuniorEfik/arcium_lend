<!--
  ArciumLend Technical Specification v1.0
  OpenClaw × Arcium Private Lending & Borrowing Platform
  Sections: OpenClaw Skill Spec | Arcium MXE Circuits | System Architecture | Smart Contracts
-->

# PRIVATE LENDING & BORROWING PLATFORM

*Technical Specification: OpenClaw × Arcium Integration*

| **PART 1 — OPENCLAW SKILL SPECIFICATION** |

# 1. OpenClaw Skill Specification

OpenClaw skills are modular, markdown-defined agent capabilities that instruct an autonomous AI agent how to interact with an external protocol. This specification defines the complete skill set required for the private lending and borrowing platform. Three core skills are required: the Lending Monitor Skill, the Execution Skill, and the Credit Oracle Skill.

## 1.1 Skill Architecture Overview

An OpenClaw skill is composed of four required blocks: a metadata header, a context block that tells the agent what the protocol does, a toolset block listing available on-chain and off-chain calls, and a decision policy block defining the rules the agent must follow. All skills are written in a structured markdown format and loaded into the agent's context at runtime.

**Skill File Structure**

```
skill.md
├── --- (YAML frontmatter: name, version, protocol_address, chain)
├── \## Context → What the protocol is and does
├── \## Tools → Available function calls (on-chain + API)
├── \## Decision Rules → When and how the agent should act
└── \## Safety Limits → Hard caps, spend limits, kill switches
```

## 1.2 Skill 1 — Lending Monitor Skill

| *Purpose: Continuously watch a user's encrypted position via Arcium's MXE query API and emit alerts or trigger downstream skills when health thresholds are breached.* |

**Frontmatter**

```
---
name: private-lending-monitor
version: 1.0.0
```

>
> protocol: ArciumLend
```
chain: solana-mainnet
arcium_mxe_endpoint: https://mxe.arcium.network/v1/query
```

>
> check_interval_seconds: 30
>
> requires_auth: encrypted_user_key
```
---
```

**Context Block**

The agent is told the following in the context block:

- ArciumLend is a confidential lending protocol on Solana where user positions are encrypted inside an Arcium Multi-Party Execution Environment (MXE).

- The agent has read-only access to a user's position via the MXE query API, using the user's encrypted key. Position values (collateral, debt, health factor) are never decrypted in plaintext — the agent only receives comparison results (e.g., 'health factor is BELOW 1.3').

- The agent must never cache, log, or transmit raw position values. All sensitive comparisons occur inside the MXE.

**Tools Block — Monitor Skill**

| **Tool Name**      | **Description**                                                                                  | **Parameters**                                   |
| mxe.check_health   | Query Arcium MXE for position health status. Returns threshold comparison only — not raw values. | user_key_enc, threshold: float                   |
| mxe.get_ltv_status | Returns whether current LTV is above a given ratio. Result: SAFE \| WARNING \| CRITICAL          | user_key_enc, ltv_limit: float                   |
| notify.send_alert  | Send push notification or Telegram/Discord message to user.                                      | user_id, message, severity: info\|warn\|critical |
| skill.trigger      | Invoke another OpenClaw skill (e.g., the Execution Skill).                                       | skill_name, payload: object                      |

**Decision Rules — Monitor Skill**

The agent evaluates the following rules on every check interval:

- IF health_factor \< 1.5 AND health_factor \>= 1.3 → send WARNING alert. Do not trigger execution.

- IF health_factor \< 1.3 AND health_factor \>= 1.1 → send CRITICAL alert AND trigger auto-repay skill with payload: { mode: 'partial', target_health: 1.6 }.

- IF health_factor \< 1.1 → send CRITICAL alert AND trigger emergency-exit skill. Log incident for user review.

- IF ltv_status == CRITICAL AND user has set auto_collateral_top_up: true → trigger collateral top-up execution.

- NEVER execute any transaction without prior user-defined consent policy loaded from settings.

## 1.3 Skill 2 — Execution Skill

| *Purpose: Execute on-chain actions — repayments, collateral top-ups, full exits — on behalf of the user. All actions are bounded by user-defined consent policies and hard safety limits.* |

**Tools Block — Execution Skill**

| **Tool Name**              | **Description**                                                          | **Parameters**                          |
| contract.repay_partial     | Repay a percentage of outstanding debt to bring health factor to target. | amount_pct: float, target_health: float |
| contract.top_up_collateral | Deposit additional collateral from user's connected wallet.              | amount: u64, asset: string              |
| contract.close_position    | Repay all debt and withdraw all collateral. Full exit.                   | confirm: bool                           |
| wallet.get_balance         | Check user's wallet balance for a given asset before executing.          | asset: string                           |
| mxe.confirm_execution      | After execution, query MXE to confirm new health factor meets target.    | user_key_enc, target_health: float      |

**Safety Limits Block**

These rules are absolute and cannot be overridden by any user instruction or downstream skill:

- Maximum single-transaction spend: 5% of total collateral value.

- Maximum auto-repayments per 24-hour window: 3.

- Always verify wallet balance before executing. Never attempt a transaction that would drain user's full wallet.

- After every execution, call mxe.confirm_execution and log the result. If confirmation fails, halt and alert.

- All transactions must be signed by the user's connected wallet. The agent never holds private keys.

## 1.4 Skill 3 — Credit Oracle Skill

| *Purpose: Build a private credit score for a user based on their historical on-chain activity. The score is computed inside an Arcium MXE and is used to set personalized interest rates — without the user's history ever being exposed.* |

**Credit Score Inputs (Processed Inside MXE)**

| **Input Signal**     | **Description**                                                   | **Weight** |
| Repayment History    | Number and timing of past repayments on any lending protocol      | 35%        |
| Liquidation Count    | Number of liquidation events in past 12 months                    | 25%        |
| Collateral Diversity | Variety of assets used as collateral (reduces concentration risk) | 15%        |
| Position Age         | How long the user has maintained open positions on-chain          | 15%        |
| Wallet Age           | Age of the wallet and transaction volume history                  | 10%        |

**Output — Credit Tier**

| **Tier** | **Score Range**         | **Interest Rate Modifier** |
| Platinum | 850–1000                | –1.5% below base rate      |
| Gold     | 700–849                 | –0.75% below base rate     |
| Silver   | 550–699                 | Base rate (no modifier)    |
| Bronze   | 400–549                 | +0.5% above base rate      |
| Unrated  | Below 400 or no history | +1.0% above base rate      |

The credit score is recomputed weekly inside the MXE. The only value that ever leaves the MXE is the resulting tier label (e.g., 'Gold') — never the raw score or any constituent signals. Smart contracts read the tier label to set the borrower's interest rate on each new loan.

| **PART 2 — ARCIUM MXE CIRCUIT DESIGN FOR LTV** |

# 2. Arcium MXE Circuit Design — LTV & Liquidation

This section defines the confidential computation circuits that run inside Arcium's Multi-Party Execution Environments (MXEs). Circuits are written in Arcis — Arcium's Rust-based domain-specific language for MPC programs. Each circuit operates entirely on encrypted inputs and produces encrypted outputs or boolean comparison results, ensuring that no intermediate state is ever revealed.

## 2.1 MXE Fundamentals for This Use Case

An Arcium MXE is a cryptographic compute environment where a program (circuit) is executed across multiple nodes using secret-sharing. No single node sees any plaintext value. The key properties leveraged by this platform are:

- Encrypted Inputs: Collateral value, debt value, and asset prices are all submitted to the MXE in encrypted form using the user's public key and Arcium's threshold encryption scheme.

- Private Computation: All arithmetic — division, comparison, multiplication — occurs on secret-shared values. The MXE nodes collectively compute results without any node learning the inputs.

- Verified Outputs: The MXE emits a ZK proof of correct execution alongside the output. This proof is verified on-chain before any smart contract acts on the result.

- Selective Disclosure: Only the final result (e.g., a health factor tier or a boolean 'is_solvent') is revealed — not the values that produced it.

## 2.2 Circuit 1 — LTV Calculation Circuit

| *Computes Loan-to-Value ratio from encrypted collateral and debt values. Outputs an LTV tier (SAFE / WARNING / CRITICAL) without revealing raw values.* |

**Circuit Inputs**

| **Input**              | **Type**       | **Description**                                                                                 |
| collateral_usd         | Encrypted u128 | Total collateral value in USD, scaled by 1e6. Encrypted with user's pub key.                    |
| debt_usd               | Encrypted u128 | Total outstanding debt in USD, scaled by 1e6. Encrypted with user's pub key.                    |
| ltv_warning_threshold  | Public u32     | Warning LTV threshold as integer percentage (e.g., 75 = 75%). Public parameter set by protocol. |
| ltv_critical_threshold | Public u32     | Critical LTV threshold (e.g., 85 = 85%). Public parameter set by protocol.                      |

**Arcis Circuit Pseudocode**

> \#\[mxe_program\]
```
fn compute_ltv(
```

>
> collateral_usd: SecretU128,
>
> debt_usd: SecretU128,
>
> ltv_warning: u32, // public
>
> ltv_critical: u32, // public
>
> ) -\> LtvStatus {
```
// All operations on SecretU128 are MPC-computed
// Scale debt to percentage of collateral
let ltv_pct = secret_div(
```

>
> secret_mul(debt_usd, SecretU128::from(100)),
>
> collateral_usd
>
> );
```
// Comparisons return encrypted booleans
let is_critical = secret_gte(ltv_pct, SecretU128::from(ltv_critical));
let is_warning = secret_gte(ltv_pct, SecretU128::from(ltv_warning));
// Reveal only the enum variant — not any values
```

>
> if reveal(is_critical) { LtvStatus::Critical }
>
> else if reveal(is_warning) { LtvStatus::Warning }
>
> else { LtvStatus::Safe }
```
}
```

**Circuit Outputs**

The circuit outputs one of three public enum values: LtvStatus::Safe, LtvStatus::Warning, or LtvStatus::Critical. A ZK proof of correct execution is bundled with the output. The smart contract verifies this proof before acting on the status.

## 2.3 Circuit 2 — Health Factor Circuit

| *Computes the full health factor score from multiple collateral assets with per-asset liquidation thresholds. Used by the OpenClaw Monitor Skill via the MXE query API.* |

**Circuit Inputs**

| **Input**             | **Type**           | **Description**                                                          |
| collateral_values\[\] | Encrypted u128\[\] | Array of collateral asset values in USD. One entry per asset type.       |
| liq_thresholds\[\]    | Public u32\[\]     | Per-asset liquidation threshold percentages. Set by protocol governance. |
| total_debt_usd        | Encrypted u128     | Total debt across all borrowing positions.                               |

**Arcis Circuit Pseudocode**

> \#\[mxe_program\]
```
fn compute_health_factor(
```

>
> collateral_values: Vec\<SecretU128\>,
>
> liq_thresholds: Vec\<u32\>, // public
>
> total_debt_usd: SecretU128,
>
> ) -\> HealthStatus {
```
// Compute weighted collateral
let mut weighted_coll = SecretU128::zero();
```

>
> for (val, threshold) in collateral_values.zip(liq_thresholds) {
```
let weighted = secret_mul(val, SecretU128::from(threshold));
let scaled = secret_div(weighted, SecretU128::from(100));
```

>
> weighted_coll = secret_add(weighted_coll, scaled);
```
}
// Health Factor = weighted_collateral / total_debt
// Scaled by 1e4 to preserve two decimal places
let hf_scaled = secret_div(
```

>
> secret_mul(weighted_coll, SecretU128::from(10000)),
>
> total_debt_usd
>
> );
```
// Reveal only threshold bucket — not the raw HF
let hf = reveal(hf_scaled);
```

>
> if hf \< 11000 { HealthStatus::Critical } // HF \< 1.1
>
> else if hf \< 13000 { HealthStatus::Danger } // HF \< 1.3
>
> else if hf \< 15000 { HealthStatus::Warning } // HF \< 1.5
>
> else { HealthStatus::Healthy }
```
}
```

## 2.4 Circuit 3 — Liquidation Authorization Circuit

| *Determines whether a position is eligible for liquidation. This circuit prevents MEV by keeping the check private until the moment of execution — the liquidation bot receives only an authorization proof, not position details.* |

This is the most MEV-sensitive computation in the protocol. In traditional DeFi, any observer can watch for positions approaching liquidation thresholds and front-run the liquidation transaction. The Arcium MXE circuit solves this by:

- Keeping all position values encrypted until the liquidation is confirmed and submitted.

- Issuing a time-bounded, single-use authorization proof that the liquidation contract verifies on-chain.

- Revealing only the debt amount to repay and the collateral to seize — never the borrower's full position.

**Liquidation Circuit Output**

| **Output Field**    | **Type** | **Revealed To**                              |
| is_liquidatable     | bool     | Public (verified on-chain via ZK proof)      |
| debt_to_repay       | u128     | Revealed only to the authorized liquidator   |
| collateral_to_seize | u128     | Revealed only to the authorized liquidator   |
| liquidation_bonus   | u32      | Public (fixed protocol parameter)            |
| authorization_proof | ZkProof  | Public (submitted to smart contract)         |
| proof_expiry_slot   | u64      | Public (proof valid for 5 Solana slots only) |

| **PART 3 — FULL SYSTEM ARCHITECTURE** |

# 3. Full System Architecture

This section defines the complete end-to-end architecture of the private lending platform. The system is organized into five layers, each with clearly defined responsibilities and interfaces. The architecture is designed for modularity — each layer can be upgraded or replaced independently as the protocol matures.

## 3.1 Layer Overview

| **Layer** | **Name**             | **Responsibility**                                                                    |
| L1        | User Interface Layer | Web and mobile client, wallet connection, position dashboard                          |
| L2        | OpenClaw Agent Layer | Autonomous monitoring, alerts, and execution of user-defined policies                 |
| L3        | Arcium MXE Layer     | All confidential computation: LTV, health factor, credit scoring, liquidation checks  |
| L4        | Protocol Logic Layer | Smart contracts for lending pools, collateral management, liquidation settlement      |
| L5        | Settlement Layer     | Solana blockchain — final on-chain state, ZK proof verification, C-SPL token balances |

## 3.2 Data Flow — Deposit & Borrow

The following describes the complete flow when a user deposits collateral and takes out a loan:

- User connects wallet and selects collateral asset and loan amount in the UI.

- UI encrypts the collateral value using Arcium's client-side encryption SDK with the user's wallet keypair. The encrypted value is submitted to the Arcium MXE — the protocol's server never sees the plaintext amount.

- The MXE ingests the encrypted collateral, runs the LTV calculation circuit, and returns a ZK proof that the requested loan is within the protocol's LTV limits, along with an encrypted health factor tier.

- The smart contract verifies the ZK proof on-chain. If valid, it mints encrypted C-SPL tokens representing the collateral position and issues the loan in the requested asset.

- The OpenClaw Monitor Skill is registered for this position with the user's encrypted key. Monitoring begins immediately.

## 3.3 Data Flow — Monitoring & Alert

- Every 30 seconds, the OpenClaw agent calls mxe.check_health with the user's encrypted key.

- The MXE runs the health factor circuit and returns a status enum: Healthy, Warning, Danger, or Critical. No raw values leave the MXE.

- If status degrades, the agent escalates through the notification tiers defined in the Monitor Skill decision rules.

- If the user has auto-actions enabled, the agent invokes the Execution Skill with the appropriate parameters. The Execution Skill verifies wallet balance, constructs the transaction, and presents it for wallet signing (the agent never holds keys).

## 3.4 Data Flow — Liquidation

- The Liquidation Engine (a separate on-chain program) periodically calls the Arcium Liquidation Authorization Circuit for positions that are approaching critical thresholds.

- If the circuit returns is_liquidatable = true, it issues a time-bounded authorization proof (valid for 5 Solana slots, approximately 2 seconds).

- An authorized liquidator (which can be a permissioned keeper bot or any user) submits the proof and a repayment transaction to the Liquidation Contract.

- The contract verifies the proof, executes the repayment and collateral seizure, and distributes the liquidation bonus. The borrower's remaining collateral (if any) is returned to their encrypted position.

- No external observer can see the position values or predict the liquidation until the proof is submitted — eliminating MEV on liquidation events.

## 3.5 Key Component Interfaces

**MXE Query API**

```
POST /v1/query
{
```

>
> "circuit": "health_factor_v1",
>
> "user_key_enc": "\<base64-encrypted-user-key\>",
>
> "params": { "thresholds": \[1.1, 1.3, 1.5\] }
```
}
```

>
> Response:
```
{
```

>
> "status": "Warning",
>
> "proof": "\<zk-proof-bytes\>",
>
> "proof_valid_until_slot": 312849201
```
}
```

**OpenClaw Skill Invocation**

```
// Agent internally resolves skill triggers
skill.trigger({
name: "private-lending-execution",
```

>
> payload: {
>
> action: "repay_partial",
>
> amount_pct: 0.20,
>
> target_health: 1.6,
>
> user_key_enc: "\<encrypted-key\>"
```
}
})
```

## 3.6 Privacy & Security Guarantees

| **Threat**            | **Mitigation**                                                          | **Mechanism**                        |
| Position Surveillance | No plaintext positions exist on-chain                                   | Arcium C-SPL + MXE encryption        |
| MEV on Liquidations   | Liquidation data hidden until 2-second proof window                     | Time-bounded ZK authorization proofs |
| Agent Key Theft       | Agent never holds private keys — only submits unsigned txns             | Wallet-signing model                 |
| MXE Node Collusion    | Requires full threshold of nodes to collude — cryptographically bounded | Shamir secret sharing across N nodes |
| Credit Score Leakage  | Only tier label (Gold/Silver/etc.) ever leaves MXE                      | MXE selective disclosure             |
| Oracle Manipulation   | Price feeds submitted through Arcium-verified oracle MXE                | Confidential oracle circuit          |

| **PART 4 — SMART CONTRACT STRUCTURE** |

# 4. Smart Contract Structure

The platform is implemented as a set of Solana programs using the Anchor framework. Each program has a single, well-defined responsibility. Programs communicate via Cross-Program Invocation (CPI) calls. All programs that handle position values interact with Arcium's C-SPL token standard for encrypted balance management.

## 4.1 Program Registry

| **Program**             | **Account Name**  | **Responsibility**                                                                 |
| Lending Pool Program    | LendingPool       | Manages collateral deposits, loan issuance, and repayments. Core lending logic.    |
| Liquidation Program     | LiquidationEngine | Verifies Arcium ZK proofs and executes liquidations. Manages keeper permissions.   |
| Credit Registry Program | CreditRegistry    | Stores encrypted credit tier labels per user. Updated weekly by MXE oracle.        |
| Interest Rate Program   | InterestRateModel | Computes per-borrower interest rates from credit tier and pool utilization.        |
| Oracle Adapter Program  | ArciumOracle      | Bridges Arcium-verified price feeds to lending contracts. Validates oracle proofs. |

## 4.2 Lending Pool Program — Account Structure

| *The core program. Holds all user position state in encrypted form. Never stores plaintext collateral or debt values — only encrypted C-SPL token balances and Arcium commitment hashes.* |

**PoolState Account**

> \#\[account\]
```
pub struct PoolState {
pub authority: Pubkey, // Protocol multisig
pub mxe_program_id: Pubkey, // Arcium MXE program address
pub total_liquidity: u128, // Public: total available liquidity
pub total_debt: u128, // Public: total outstanding debt
pub utilization_rate: u64, // Public: basis points (0–10000)
pub base_interest_rate: u64, // Public: basis points per year
pub ltv_warning_threshold: u32, // Public: e.g. 75
pub ltv_critical_threshold: u32,// Public: e.g. 85
pub liquidation_bonus: u32, // Public: e.g. 5 (5% bonus)
pub is_paused: bool, // Emergency pause flag
}
```

**UserPosition Account**

> \#\[account\]
```
pub struct UserPosition {
pub owner: Pubkey,
pub collateral_token: Pubkey, // C-SPL encrypted collateral account
pub debt_token: Pubkey, // C-SPL encrypted debt account
pub arcium_commitment: \[u8; 32\],// Commitment hash for MXE verification
pub credit_tier: CreditTier, // Gold \| Silver \| Bronze \| etc.
pub opened_at: i64, // Unix timestamp
pub last_checked_slot: u64, // Last MXE health check slot
pub auto_repay_enabled: bool,
pub auto_repay_threshold: u32, // Health factor \* 10000 (e.g., 13000 = 1.3)
}
```

**CreditTier Enum**

> \#\[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq)\]
```
pub enum CreditTier {
```

>
> Platinum, // Score 850–1000 → −1.5% rate modifier
>
> Gold, // Score 700–849 → −0.75% rate modifier
>
> Silver, // Score 550–699 → base rate
>
> Bronze, // Score 400–549 → +0.5% modifier
>
> Unrated, // No history → +1.0% modifier
```
}
```

## 4.3 Core Instructions

**deposit_collateral**

```
/// User deposits encrypted collateral into the lending pool.
/// Encrypted amount is verified against Arcium commitment.
pub fn deposit_collateral(
```

>
> ctx: Context\<DepositCollateral\>,
```
arcium_proof: Vec\<u8\>, // ZK proof from MXE
```

>
> commitment: \[u8; 32\], // Pedersen commitment to amount
>
> ) -\> Result\<()\> {
```
// 1. Verify the Arcium ZK proof on-chain
arcium::verify_proof(&ctx.accounts.mxe_program, &arcium_proof)?;
// 2. Transfer C-SPL encrypted tokens to pool
```

>
> cspl::transfer_encrypted(/\* ... \*/)?;
```
// 3. Store commitment hash in UserPosition
```

>
> ctx.accounts.position.arcium_commitment = commitment;
>
> Ok(())
```
}
```

**borrow**

```
/// Issue a loan. Requires valid LTV proof from Arcium MXE.
pub fn borrow(
```

>
> ctx: Context\<Borrow\>,
>
> amount: u64, // Public loan amount
>
> ltv_proof: Vec\<u8\>, // Arcium ZK proof: LTV \< critical threshold
>
> credit_tier: CreditTier, // From CreditRegistry
>
> ) -\> Result\<()\> {
```
// Verify LTV is acceptable per MXE proof
arcium::verify_ltv_proof(&ctx.accounts.mxe_program, &ltv_proof)?;
// Compute interest rate = base + tier modifier + utilization premium
let rate = interest_rate::compute(
```

>
> ctx.accounts.pool.base_interest_rate,
>
> credit_tier,
>
> ctx.accounts.pool.utilization_rate,
>
> );
```
// Update debt position (encrypted), emit borrow event
// ... (transfer loan asset to borrower)
```

>
> Ok(())
```
}
```

**liquidate**

```
/// Liquidate an undercollateralized position.
/// Requires valid Arcium liquidation authorization proof.
pub fn liquidate(
```

>
> ctx: Context\<Liquidate\>,
>
> auth_proof: Vec\<u8\>, // Time-bounded MXE authorization proof
>
> debt_to_repay: u64, // Revealed by MXE to authorized liquidator
>
> collateral_to_seize: u64, // Revealed by MXE to authorized liquidator
>
> ) -\> Result\<()\> {
```
// Verify proof is valid and not expired
let proof_data = arcium::verify_liquidation_proof(
```

>
> &ctx.accounts.mxe_program,
>
> &auth_proof,
>
> ctx.accounts.clock.slot,
>
> )?;
>
> require!(proof_data.is_liquidatable, ErrorCode::NotLiquidatable);
```
// Repay debt + transfer collateral to liquidator + bonus
// Update / close UserPosition account
```

>
> Ok(())
```
}
```

## 4.4 Error Codes

| **Error Code** | **Name**              | **Description**                                                  |
| 6001           | InvalidArciumProof    | Submitted ZK proof is malformed or fails verification            |
| 6002           | ProofExpired          | Liquidation authorization proof has expired (slot window passed) |
| 6003           | LtvExceeded           | Requested loan would exceed critical LTV threshold               |
| 6004           | NotLiquidatable       | Position is not below liquidation threshold per MXE proof        |
| 6005           | InsufficientLiquidity | Pool does not have sufficient liquidity for the requested loan   |
| 6006           | PositionNotFound      | No open position found for this user                             |
| 6007           | PoolPaused            | Protocol is paused — no new operations permitted                 |

## 4.5 Upgrade & Governance Path

All protocol parameters (LTV thresholds, liquidation bonus, base interest rates, MXE program IDs) are controlled by a multisig authority account. Changes require M-of-N signatures from protocol governance keyholders. The Arcium MXE program address is upgradeable via a time-locked upgrade authority with a mandatory 72-hour delay, giving users time to exit positions before any MXE logic changes take effect.

