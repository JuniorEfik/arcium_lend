use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Token, TokenAccount, Transfer};
use spl_token::instruction::initialize_account3;
use arcium_anchor::prelude::*;
use arcium_client::idl::arcium::types::CallbackAccount;
use arcium_client::idl::arcium::types::{CircuitSource, OffChainCircuitSource};
use arcium_macros::circuit_hash;

// Computation definition offsets derived from circuit names via sha256 truncation.
// These are stable identifiers that link Solana instructions to their MPC circuits.
const COMP_DEF_OFFSET_CHECK_LTV: u32 = comp_def_offset("check_ltv");
const COMP_DEF_OFFSET_AUTHORIZE_LIQUIDATION: u32 = comp_def_offset("authorize_liquidation");
const COMP_DEF_OFFSET_COMPUTE_CREDIT_SCORE: u32 = comp_def_offset("compute_credit_score");

// Liquidation authorization proof is valid for 5 Solana slots (~2 seconds).
// This prevents MEV by keeping liquidation data private until execution.
const LIQUIDATION_PROOF_SLOT_WINDOW: u64 = 5;
// Max fraction of debt that can be repaid in a single liquidation (50%).
const LIQUIDATION_CLOSE_FACTOR_PCT: u64 = 50;
/// Solana slots per year (~2.5 slots/sec): 365.25 * 24 * 3600 * 2.5
const SLOTS_PER_YEAR: u128 = 78_840_000;
/// Debt below this (0.0001 USDC) is considered dust and can be cleared for withdraw.
const DUST_THRESHOLD: u64 = 100;

/// Returns OffChain CircuitSource when CIRCUIT_BASE_URL is set at build time.
/// Set CIRCUIT_BASE_URL (e.g. https://gateway.pinata.cloud/ipfs/Qm.../) to avoid ~30 SOL upload costs.
macro_rules! offchain_circuit_source {
    ($name:literal) => {
        option_env!("CIRCUIT_BASE_URL").and_then(|base| {
            let b = base.trim_end_matches('/');
            Some(CircuitSource::OffChain(OffChainCircuitSource {
                source: format!("{}/{}.arcis", b, $name),
                hash: circuit_hash!($name),
            }))
        })
    };
}

declare_id!("4fMBTcsgoRbQbeLAF75JPieq1UaYqdwhLYCtLXnZJP4A");

#[arcium_program]
pub mod lending_pool {
    use super::*;

    // ─────────────────────────────────────────────────────────────────────────
    // POOL INITIALIZATION
    // ─────────────────────────────────────────────────────────────────────────

    pub fn init_pool(
        ctx: Context<InitPool>,
        ltv_warning_threshold: u32,
        ltv_critical_threshold: u32,
        liquidation_bonus: u32,
        base_interest_rate: u64,
    ) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused || ctx.accounts.pool.authority == Pubkey::default(),
            ErrorCode::PoolPaused);
        require!(ltv_critical_threshold > ltv_warning_threshold, ErrorCode::InvalidParameters);
        require!(ltv_critical_threshold <= 95, ErrorCode::InvalidParameters);
        require!(liquidation_bonus <= 20, ErrorCode::InvalidParameters);

        let pool = &mut ctx.accounts.pool;
        pool.authority = ctx.accounts.authority.key();
        pool.mxe_account = ctx.accounts.mxe_account.key();
        pool.total_liquidity = 0;
        pool.total_debt = 0;
        pool.utilization_rate = 0;
        pool.base_interest_rate = base_interest_rate;
        pool.ltv_warning_threshold = ltv_warning_threshold;
        pool.ltv_critical_threshold = ltv_critical_threshold;
        pool.liquidation_bonus = liquidation_bonus;
        pool.is_paused = false;
        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // INIT POOL VAULT
    // Creates the SPL token account at the pool vault PDA for a collateral mint.
    // Must be called once per collateral type before the first deposit.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn init_pool_vault(ctx: Context<InitPoolVault>) -> Result<()> {
        let mint_key = ctx.accounts.collateral_mint.key();
        let bump = ctx.bumps.pool_vault;
        let pool_seeds: &[&[&[u8]]] = &[
            &[b"pool", mint_key.as_ref(), core::slice::from_ref(&bump)],
        ];
        const TOKEN_ACCOUNT_LEN: usize = 165;
        let rent = Rent::get()?;
        let lamports = rent.minimum_balance(TOKEN_ACCOUNT_LEN);

        system_program::create_account(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                anchor_lang::system_program::CreateAccount {
                    from: ctx.accounts.authority.to_account_info(),
                    to: ctx.accounts.pool_vault.to_account_info(),
                },
                pool_seeds,
            ),
            lamports,
            TOKEN_ACCOUNT_LEN as u64,
            &ctx.accounts.token_program.key(),
        )?;

        let ix = initialize_account3(
            &ctx.accounts.token_program.key(),
            &ctx.accounts.pool_vault.key(),
            &ctx.accounts.collateral_mint.key(),
            &ctx.accounts.pool_vault.key(), // owner = pool vault PDA (program signs for withdrawals)
        )?;
        anchor_lang::solana_program::program::invoke_signed(
            &ix,
            &[
                ctx.accounts.pool_vault.to_account_info(),
                ctx.accounts.collateral_mint.to_account_info(),
                ctx.accounts.token_program.to_account_info(),
            ],
            pool_seeds,
        )?;

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // COMPUTATION DEFINITION INITIALIZERS
    // Called once after deployment to register each MPC circuit on-chain.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn init_check_ltv_comp_def(ctx: Context<InitCheckLtvCompDef>) -> Result<()> {
        init_comp_def(ctx.accounts, offchain_circuit_source!("check_ltv"), None)?;
        Ok(())
    }

    pub fn init_check_health_factor_comp_def(ctx: Context<InitCheckHealthFactorCompDef>) -> Result<()> {
        init_comp_def(ctx.accounts, offchain_circuit_source!("check_health_factor"), None)?;
        Ok(())
    }

    pub fn init_authorize_liquidation_comp_def(ctx: Context<InitAuthorizeLiquidationCompDef>) -> Result<()> {
        init_comp_def(ctx.accounts, offchain_circuit_source!("authorize_liquidation"), None)?;
        Ok(())
    }

    pub fn init_compute_credit_score_comp_def(ctx: Context<InitComputeCreditScoreCompDef>) -> Result<()> {
        init_comp_def(ctx.accounts, offchain_circuit_source!("compute_credit_score"), None)?;
        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // DEPOSIT COLLATERAL
    // User deposits SPL tokens as collateral. The amount is committed via
    // Arcium Pedersen commitment; the plaintext amount is stored for pool
    // accounting but position value remains private (only commitment on-chain).
    // ─────────────────────────────────────────────────────────────────────────

    pub fn deposit_collateral(
        ctx: Context<DepositCollateral>,
        amount: u64,
        arcium_commitment: [u8; 32],
    ) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused, ErrorCode::PoolPaused);
        require!(amount > 0, ErrorCode::InvalidParameters);

        // Transfer collateral tokens from user to pool vault
        let transfer_ctx = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user_token_account.to_account_info(),
                to: ctx.accounts.pool_vault.to_account_info(),
                authority: ctx.accounts.depositor.to_account_info(),
            },
        );
        token::transfer(transfer_ctx, amount)?;

        let current_slot = Clock::get()?.slot;
        accrue_interest(&mut ctx.accounts.position, &mut ctx.accounts.pool, current_slot)?;

        // Initialize or update position
        let position = &mut ctx.accounts.position;
        if position.owner == Pubkey::default() {
            position.owner = ctx.accounts.depositor.key();
            position.collateral_mint = ctx.accounts.collateral_mint.key();
            position.credit_tier = 4u8; // Unrated
            position.opened_at = Clock::get()?.unix_timestamp;
            position.auto_repay_enabled = false;
            position.auto_repay_threshold = 13000; // HF 1.3 * 10000
        }

        position.collateral_amount = position.collateral_amount.checked_add(amount)
            .ok_or(ErrorCode::InvalidParameters)?;
        position.arcium_commitment = arcium_commitment;
        position.last_checked_slot = current_slot;

        // Update pool liquidity
        let pool = &mut ctx.accounts.pool;
        pool.total_liquidity = pool.total_liquidity.checked_add(amount as u128)
            .ok_or(ErrorCode::InvalidParameters)?;

        emit!(CollateralDepositedEvent {
            user: ctx.accounts.depositor.key(),
            amount,
            commitment: arcium_commitment,
        });

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // QUEUE LTV CHECK
    // Submits encrypted collateral + debt values to the Arcium MXE for
    // confidential LTV computation. The MXE returns a tier (Safe/Warning/Critical)
    // without revealing the raw values. Used as a prerequisite for borrow.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn queue_check_ltv(
        ctx: Context<QueueCheckLtv>,
        computation_offset: u64,
        // Encrypted LtvInputs: 4 fields (collateral_usd u128, debt_usd u128, ltv_warning u32, ltv_critical u32)
        ciphertext_0: [u8; 32],
        ciphertext_1: [u8; 32],
        ciphertext_2: [u8; 32],
        ciphertext_3: [u8; 32],
        pub_key: [u8; 32],
        nonce: u128,
        requested_borrow_amount: u64,
    ) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused, ErrorCode::PoolPaused);

        // Store the pending borrow amount so the callback can complete it
        let pending = &mut ctx.accounts.pending_borrow;
        pending.borrower = ctx.accounts.borrower.key();
        pending.amount = requested_borrow_amount;
        pending.computation_offset = computation_offset;
        pending.slot = Clock::get()?.slot;

        let args = ArgBuilder::new()
            .x25519_pubkey(pub_key)
            .plaintext_u128(nonce)
            .encrypted_u128(ciphertext_0)
            .encrypted_u128(ciphertext_1)
            .encrypted_u32(ciphertext_2)
            .encrypted_u32(ciphertext_3)
            .build();

        ctx.accounts.sign_pda_account.bump = ctx.bumps.sign_pda_account;

        queue_computation(
            ctx.accounts,
            computation_offset,
            args,
            vec![CheckLtvCallback::callback_ix(
                computation_offset,
                &ctx.accounts.mxe_account,
                &[
                    CallbackAccount { pubkey: ctx.accounts.pending_borrow.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.position.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.pool.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.pool_vault.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.user_token_account.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.token_program.key(), is_writable: false },
                ]
            )?],
            1,
            0,
        )?;

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LTV CALLBACK
    // Called by the Arcium cluster after LTV computation completes.
    // If LTV is Safe or Warning, proceeds with the borrow.
    // ─────────────────────────────────────────────────────────────────────────

    #[arcium_callback(encrypted_ix = "check_ltv")]
    pub fn check_ltv_callback(
        ctx: Context<CheckLtvCallback>,
        output: SignedComputationOutputs<CheckLtvOutput>,
    ) -> Result<()> {
        let ltv_tier = match output.verify_output(
            &ctx.accounts.cluster_account,
            &ctx.accounts.computation_account,
        ) {
            Ok(CheckLtvOutput { field_0 }) => field_0,
            Err(e) => {
                msg!("LTV computation error: {}", e);
                return Err(ErrorCode::InvalidArciumProof.into());
            }
        };

        let pending = &ctx.accounts.pending_borrow;

        // Health-check mode: amount=0 indicates Monitor skill, not borrow. Reuses check_ltv circuit.
        if pending.amount == 0 {
            let current_slot = Clock::get()?.slot;
            accrue_interest(&mut ctx.accounts.position, &mut ctx.accounts.pool, current_slot)?;
            let health_tier = ltv_tier.min(3); // 0=Healthy, 1=Warning, 2=Danger, 3=Critical
            let position = &mut ctx.accounts.position;
            position.last_health_tier = health_tier;
            position.last_checked_slot = current_slot;
            emit!(HealthStatusUpdatedEvent {
                user: position.owner,
                health_tier,
                slot: Clock::get()?.slot,
            });
            return Ok(());
        }

        // Borrow mode: ltv_tier 0=Safe, 1=Warning allowed; 2=Critical rejected
        require!(ltv_tier < 2, ErrorCode::LtvExceeded);
        let current_slot = Clock::get()?.slot;
        accrue_interest(&mut ctx.accounts.position, &mut ctx.accounts.pool, current_slot)?;

        let pool = &mut ctx.accounts.pool;
        // Enforce borrow limit from on-chain collateral. Prevents client from lying to MXE
        // (e.g. claiming fake collateral to borrow more than their deposit allows).
        // Collateral and debt use same token/decimals; max_debt = collateral * ltv_critical%.
        let max_debt = (ctx.accounts.position.collateral_amount as u128
            * pool.ltv_critical_threshold as u128)
            / 100;
        let new_debt =
            ctx.accounts.position.debt_amount as u128 + pending.amount as u128;
        require!(new_debt <= max_debt, ErrorCode::LtvExceeded);

        require!(
            pool.total_liquidity >= pool.total_debt + pending.amount as u128,
            ErrorCode::InsufficientLiquidity
        );

        // Compute per-borrower interest rate from credit tier (u8) and utilization
        let rate_modifier: i64 = match ctx.accounts.position.credit_tier {
            0 => -150, // Platinum: -1.5% in basis points
            1 => -75,  // Gold:     -0.75%
            2 => 0,    // Silver:    base rate
            3 => 50,   // Bronze:   +0.5%
            _ => 100,  // Unrated:  +1.0%
        };

        let utilization_premium = pool.utilization_rate / 100; // Simple premium
        let effective_rate = (pool.base_interest_rate as i64 + rate_modifier + utilization_premium as i64)
            .max(0) as u64;

        // Update position and pool state
        let position = &mut ctx.accounts.position;
        position.debt_amount = position.debt_amount
            .checked_add(pending.amount)
            .ok_or(ErrorCode::InvalidParameters)?;
        position.interest_rate = effective_rate;
        position.last_checked_slot = current_slot;

        pool.total_debt = pool.total_debt
            .checked_add(pending.amount as u128)
            .ok_or(ErrorCode::InvalidParameters)?;
        pool.utilization_rate = if pool.total_liquidity > 0 {
            ((pool.total_debt * 10000) / pool.total_liquidity) as u64
        } else {
            0
        };

        // Transfer borrowed tokens from pool vault to user
        let pool_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            ctx.accounts.position.collateral_mint.as_ref(),
            &[ctx.bumps.pool_vault],
        ]];
        let transfer_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.pool_vault.to_account_info(),
                to: ctx.accounts.user_token_account.to_account_info(),
                authority: ctx.accounts.pool_vault.to_account_info(),
            },
            pool_seeds,
        );
        token::transfer(transfer_ctx, pending.amount)?;

        emit!(BorrowExecutedEvent {
            user: pending.borrower,
            amount: pending.amount,
            rate: effective_rate,
            ltv_tier,
        });

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // REPAY
    // User repays outstanding debt. Fully public operation.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn repay(ctx: Context<Repay>, amount: u64) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused, ErrorCode::PoolPaused);
        require!(amount > 0, ErrorCode::InvalidParameters);
        require!(ctx.accounts.position.owner == ctx.accounts.repayer.key(), ErrorCode::Unauthorized);
        require!(ctx.accounts.position.debt_amount > 0, ErrorCode::PositionNotFound);

        let current_slot = Clock::get()?.slot;
        accrue_interest(&mut ctx.accounts.position, &mut ctx.accounts.pool, current_slot)?;

        let position = &mut ctx.accounts.position;
        let repay_amount = amount.min(position.debt_amount);

        let transfer_ctx = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.user_token_account.to_account_info(),
                to: ctx.accounts.pool_vault.to_account_info(),
                authority: ctx.accounts.repayer.to_account_info(),
            },
        );
        token::transfer(transfer_ctx, repay_amount)?;

        position.debt_amount -= repay_amount;

        let pool = &mut ctx.accounts.pool;
        pool.total_debt = pool.total_debt.saturating_sub(repay_amount as u128);

        // Zero out dust (rounding leftovers < 0.0001 USDC) so user can withdraw
        if position.debt_amount > 0 && position.debt_amount < DUST_THRESHOLD {
            let dust = position.debt_amount;
            position.debt_amount = 0;
            pool.total_debt = pool.total_debt.saturating_sub(dust as u128);
        }

        pool.utilization_rate = if pool.total_liquidity > 0 {
            ((pool.total_debt * 10000) / pool.total_liquidity) as u64
        } else {
            0
        };

        emit!(RepaymentEvent {
            user: ctx.accounts.repayer.key(),
            amount: repay_amount,
            remaining_debt: position.debt_amount,
        });

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // WITHDRAW COLLATERAL
    // User withdraws collateral after full repayment.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn withdraw_collateral(ctx: Context<WithdrawCollateral>, amount: u64) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused, ErrorCode::PoolPaused);

        let position = &ctx.accounts.position;
        require!(position.owner == ctx.accounts.withdrawer.key(), ErrorCode::Unauthorized);
        require!(position.debt_amount < DUST_THRESHOLD, ErrorCode::LtvExceeded); // Must repay first (dust < 0.0001 USDC allowed)
        require!(amount <= position.collateral_amount, ErrorCode::InvalidParameters);

        let pool_seeds: &[&[&[u8]]] = &[&[
            b"pool",
            position.collateral_mint.as_ref(),
            &[ctx.bumps.pool_vault],
        ]];
        let transfer_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.pool_vault.to_account_info(),
                to: ctx.accounts.user_token_account.to_account_info(),
                authority: ctx.accounts.pool_vault.to_account_info(),
            },
            pool_seeds,
        );
        token::transfer(transfer_ctx, amount)?;

        let position = &mut ctx.accounts.position;
        position.collateral_amount -= amount;

        let pool = &mut ctx.accounts.pool;
        pool.total_liquidity = pool.total_liquidity.saturating_sub(amount as u128);

        emit!(WithdrawalEvent {
            user: ctx.accounts.withdrawer.key(),
            amount,
        });

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // QUEUE HEALTH CHECK (workaround: reuses check_ltv circuit)
    // Client passes LtvInputs { collateral_cents, debt_cents, 67, 91 } for HF tiers.
    // Callback detects amount=0 and emits HealthStatusUpdatedEvent.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn queue_health_check(
        ctx: Context<QueueHealthCheck>,
        computation_offset: u64,
        ciphertext_0: [u8; 32],
        ciphertext_1: [u8; 32],
        ciphertext_2: [u8; 32],
        ciphertext_3: [u8; 32],
        pub_key: [u8; 32],
        nonce: u128,
    ) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused, ErrorCode::PoolPaused);

        let state = &mut ctx.accounts.health_check_state;
        state.borrower = ctx.accounts.payer.key();
        state.amount = 0;  // Sentinel: callback does health update, not borrow
        state.computation_offset = computation_offset;
        state.slot = Clock::get()?.slot;

        let args = ArgBuilder::new()
            .x25519_pubkey(pub_key)
            .plaintext_u128(nonce)
            .encrypted_u128(ciphertext_0)
            .encrypted_u128(ciphertext_1)
            .encrypted_u32(ciphertext_2)
            .encrypted_u32(ciphertext_3)
            .build();

        ctx.accounts.sign_pda_account.bump = ctx.bumps.sign_pda_account;

        queue_computation(
            ctx.accounts,
            computation_offset,
            args,
            vec![CheckLtvCallback::callback_ix(
                computation_offset,
                &ctx.accounts.mxe_account,
                &[
                    CallbackAccount { pubkey: ctx.accounts.health_check_state.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.position.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.pool.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.pool_vault.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.user_token_account.key(), is_writable: true },
                    CallbackAccount { pubkey: ctx.accounts.token_program.key(), is_writable: false },
                ]
            )?],
            1,
            0,
        )?;

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // QUEUE LIQUIDATION AUTHORIZATION
    // Called by the LiquidationEngine (keeper bot). Submits the position to the
    // Arcium MXE to get a time-bounded authorization proof. If eligible, the
    // sealed LiquidationAmounts are returned to the authorized liquidator only.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn queue_authorize_liquidation(
        ctx: Context<QueueAuthorizeLiquidation>,
        computation_offset: u64,
        // Encrypted LiquidationInputs + liquidator's x25519 pubkey for sealing
        position_ciphertext: [u8; 32],
        position_pub_key: [u8; 32],
        position_nonce: u128,
        liquidator_x25519_pubkey: [u8; 32],
    ) -> Result<()> {
        require!(!ctx.accounts.pool.is_paused, ErrorCode::PoolPaused);

        // Store pending liquidation state for the callback
        let pending = &mut ctx.accounts.pending_liquidation;
        pending.borrower = ctx.accounts.borrower_position.owner;
        pending.liquidator = ctx.accounts.liquidator.key();
        pending.computation_offset = computation_offset;
        pending.authorized_slot = Clock::get()?.slot;

        let args = ArgBuilder::new()
            // First arg: encrypted LiquidationInputs (Enc<Shared, ...>)
            .x25519_pubkey(position_pub_key)
            .plaintext_u128(position_nonce)
            .encrypted_u128(position_ciphertext)
            // Second arg: liquidator's Shared pubkey for sealing the amounts
            .x25519_pubkey(liquidator_x25519_pubkey)
            .build();

        ctx.accounts.sign_pda_account.bump = ctx.bumps.sign_pda_account;

        queue_computation(
            ctx.accounts,
            computation_offset,
            args,
            vec![AuthorizeLiquidationCallback::callback_ix(
                computation_offset,
                &ctx.accounts.mxe_account,
                &[
                    CallbackAccount { pubkey: ctx.accounts.pending_liquidation.key(), is_writable: true },
                ]
            )?],
            1,
            0,
        )?;

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LIQUIDATION AUTHORIZATION CALLBACK
    // Receives the sealed liquidation amounts from the MXE. The amounts are
    // re-encrypted for the authorized liquidator — no one else can read them.
    // The liquidator decrypts off-chain and submits the `liquidate` instruction.
    // ─────────────────────────────────────────────────────────────────────────

    #[arcium_callback(encrypted_ix = "authorize_liquidation")]
    pub fn authorize_liquidation_callback(
        ctx: Context<AuthorizeLiquidationCallback>,
        output: SignedComputationOutputs<AuthorizeLiquidationOutput>,
    ) -> Result<()> {
        let is_liquidatable = match output.verify_output(
            &ctx.accounts.cluster_account,
            &ctx.accounts.computation_account,
        ) {
            Ok(AuthorizeLiquidationOutput { field_0 }) => field_0,
            Err(e) => {
                msg!("Liquidation auth computation error: {}", e);
                return Err(ErrorCode::InvalidArciumProof.into());
            }
        };

        let pending = &mut ctx.accounts.pending_liquidation;
        pending.is_liquidatable = is_liquidatable;
        pending.authorized_slot = Clock::get()?.slot;

        emit!(LiquidationAuthorizedEvent {
            borrower: pending.borrower,
            liquidator: pending.liquidator,
            is_liquidatable,
            computation_slot: pending.authorized_slot,
        });

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // LIQUIDATE
    // Authorized liquidator submits decrypted amounts (revealed to them by MXE)
    // along with the pending authorization. The contract verifies:
    //   1. The authorization was issued for this borrower/liquidator pair.
    //   2. The authorization has not expired (≤5 slot window).
    //   3. The amounts are within protocol limits.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn liquidate(
        ctx: Context<Liquidate>,
        debt_to_repay: u64,
        collateral_to_seize: u64,
    ) -> Result<()> {
        let current_slot = Clock::get()?.slot;
        let pending = &ctx.accounts.pending_liquidation;

        require!(pending.is_liquidatable, ErrorCode::NotLiquidatable);
        require!(
            pending.liquidator == ctx.accounts.liquidator.key(),
            ErrorCode::Unauthorized
        );
        require!(
            current_slot <= pending.authorized_slot + LIQUIDATION_PROOF_SLOT_WINDOW,
            ErrorCode::ProofExpired
        );

        accrue_interest(&mut ctx.accounts.position, &mut ctx.accounts.pool, current_slot)?;

        let collateral_mint = ctx.accounts.position.collateral_mint;
        let position = &mut ctx.accounts.position;
        let pool = &mut ctx.accounts.pool;

        // On-chain bounds: close factor (max 50% of debt per tx) and position limits
        let max_repay = (position.debt_amount as u128 * LIQUIDATION_CLOSE_FACTOR_PCT as u128) / 100;
        require!(
            debt_to_repay as u128 <= max_repay && debt_to_repay <= position.debt_amount,
            ErrorCode::InvalidParameters
        );

        // Apply liquidation bonus
        let bonus_amount = (collateral_to_seize as u128 * pool.liquidation_bonus as u128) / 100;
        let total_seize = collateral_to_seize as u128 + bonus_amount;
        require!(
            total_seize <= position.collateral_amount as u128,
            ErrorCode::InvalidParameters
        );

        let repay_amount = debt_to_repay;
        let seize_amount = total_seize as u64;
        let pool_vault_bump = ctx.bumps.pool_vault;

        // 1. Liquidator repays debt: transfer USDC from liquidator to pool vault
        let repay_ctx = CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.liquidator_token_account.to_account_info(),
                to: ctx.accounts.pool_vault.to_account_info(),
                authority: ctx.accounts.liquidator.to_account_info(),
            },
        );
        token::transfer(repay_ctx, repay_amount)?;

        // 2. Seize collateral + bonus: transfer from pool vault to liquidator
        let pool_seeds: &[&[&[u8]]] = &[&[b"pool", collateral_mint.as_ref(), &[pool_vault_bump]]];
        let seize_ctx = CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.pool_vault.to_account_info(),
                to: ctx.accounts.liquidator_token_account.to_account_info(),
                authority: ctx.accounts.pool_vault.to_account_info(),
            },
            pool_seeds,
        );
        token::transfer(seize_ctx, seize_amount)?;

        // Update accounting
        position.debt_amount -= repay_amount;
        position.collateral_amount -= seize_amount;
        pool.total_debt = pool.total_debt.saturating_sub(repay_amount as u128);
        pool.total_liquidity = pool.total_liquidity.saturating_sub(seize_amount as u128);

        // Update utilization
        pool.utilization_rate = if pool.total_liquidity > 0 {
            ((pool.total_debt * 10000) / pool.total_liquidity) as u64
        } else {
            0
        };

        emit!(LiquidationExecutedEvent {
            borrower: position.owner,
            liquidator: ctx.accounts.liquidator.key(),
            debt_repaid: repay_amount,
            collateral_seized: seize_amount,
        });

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // QUEUE CREDIT SCORE COMPUTATION
    // Called weekly by the Credit Oracle OpenClaw skill. Submits on-chain
    // activity signals (encrypted) to the MXE for private credit scoring.
    // Only the resulting CreditTier label is revealed — never the raw score.
    // ─────────────────────────────────────────────────────────────────────────

    pub fn queue_compute_credit_score(
        ctx: Context<QueueComputeCreditScore>,
        computation_offset: u64,
        ciphertext: [u8; 32],
        pub_key: [u8; 32],
        nonce: u128,
    ) -> Result<()> {
        let args = ArgBuilder::new()
            .x25519_pubkey(pub_key)
            .plaintext_u128(nonce)
            .encrypted_u128(ciphertext)
            .build();

        ctx.accounts.sign_pda_account.bump = ctx.bumps.sign_pda_account;

        queue_computation(
            ctx.accounts,
            computation_offset,
            args,
            vec![ComputeCreditScoreCallback::callback_ix(
                computation_offset,
                &ctx.accounts.mxe_account,
                &[
                    CallbackAccount { pubkey: ctx.accounts.position.key(), is_writable: true },
                ]
            )?],
            1,
            0,
        )?;

        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // CREDIT SCORE CALLBACK
    // Records the CreditTier label. The raw score never leaves the MXE.
    // ─────────────────────────────────────────────────────────────────────────

    #[arcium_callback(encrypted_ix = "compute_credit_score")]
    pub fn compute_credit_score_callback(
        ctx: Context<ComputeCreditScoreCallback>,
        output: SignedComputationOutputs<ComputeCreditScoreOutput>,
    ) -> Result<()> {
        let tier_byte = match output.verify_output(
            &ctx.accounts.cluster_account,
            &ctx.accounts.computation_account,
        ) {
            Ok(ComputeCreditScoreOutput { field_0 }) => field_0,
            Err(e) => {
                msg!("Credit score computation error: {}", e);
                return Err(ErrorCode::InvalidArciumProof.into());
            }
        };

        // tier_byte: 0=Platinum, 1=Gold, 2=Silver, 3=Bronze, 4=Unrated
        let position = &mut ctx.accounts.position;
        let old_tier = position.credit_tier;
        position.credit_tier = tier_byte;
        position.last_checked_slot = Clock::get()?.slot;

        emit!(CreditTierUpdatedEvent {
            user: position.owner,
            new_tier: tier_byte,
        });

        msg!("Credit tier updated: {} -> {}", old_tier, position.credit_tier);
        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ADMIN: SET AUTO-REPAY PREFERENCE
    // ─────────────────────────────────────────────────────────────────────────

    pub fn set_auto_repay(
        ctx: Context<SetAutoRepay>,
        enabled: bool,
        threshold: u32,
    ) -> Result<()> {
        let position = &mut ctx.accounts.position;
        require!(position.owner == ctx.accounts.user.key(), ErrorCode::Unauthorized);
        position.auto_repay_enabled = enabled;
        position.auto_repay_threshold = threshold;
        Ok(())
    }

    // ─────────────────────────────────────────────────────────────────────────
    // ADMIN: PAUSE / UNPAUSE
    // ─────────────────────────────────────────────────────────────────────────

    pub fn set_paused(ctx: Context<AdminAction>, paused: bool) -> Result<()> {
        require!(
            ctx.accounts.authority.key() == ctx.accounts.pool.authority,
            ErrorCode::Unauthorized
        );
        ctx.accounts.pool.is_paused = paused;
        Ok(())
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// ON-CHAIN ACCOUNTS
// ─────────────────────────────────────────────────────────────────────────────

/// Global pool state. Public parameters only — all position values stay private.
#[account]
#[derive(InitSpace)]
pub struct PoolState {
    pub authority: Pubkey,
    /// The MXE account address, used to derive all Arcium PDA accounts.
    pub mxe_account: Pubkey,
    pub total_liquidity: u128,
    pub total_debt: u128,
    /// Utilization rate in basis points (0–10000).
    pub utilization_rate: u64,
    /// Base annual interest rate in basis points.
    pub base_interest_rate: u64,
    /// LTV percentage threshold for Warning tier (e.g., 75).
    pub ltv_warning_threshold: u32,
    /// LTV percentage threshold for Critical tier (e.g., 85).
    pub ltv_critical_threshold: u32,
    /// Liquidation bonus paid to keeper in percent (e.g., 5).
    pub liquidation_bonus: u32,
    pub is_paused: bool,
}

/// Per-user position. Stores encrypted commitment hash and credit tier only.
/// Raw collateral/debt amounts are stored for pool accounting but the USD
/// values used in LTV computation remain encrypted and are never on-chain.
#[account]
#[derive(InitSpace)]
pub struct UserPosition {
    pub owner: Pubkey,
    pub collateral_mint: Pubkey,
    /// SPL token balance (public, for accounting). USD value stays private in MXE.
    pub collateral_amount: u64,
    /// Debt in loan token units.
    pub debt_amount: u64,
    /// Per-annum interest rate in basis points for this borrower.
    pub interest_rate: u64,
    /// Pedersen commitment to the encrypted position value, used by MXE for verification.
    pub arcium_commitment: [u8; 32],
    /// Credit tier as u8: 0=Platinum, 1=Gold, 2=Silver, 3=Bronze, 4=Unrated.
    pub credit_tier: u8,
    pub opened_at: i64,
    pub last_checked_slot: u64,
    /// Last known health tier from MXE (0=Healthy, 1=Warning, 2=Danger, 3=Critical).
    pub last_health_tier: u8,
    pub auto_repay_enabled: bool,
    /// Health factor × 10000 that triggers auto-repay (e.g., 13000 = HF 1.3).
    pub auto_repay_threshold: u32,
}

/// Accrues interest on a position since last_checked_slot. Updates debt_amount,
/// pool total_debt, and last_checked_slot. No-op if debt is 0.
fn accrue_interest(
    position: &mut UserPosition,
    pool: &mut PoolState,
    current_slot: u64,
) -> Result<()> {
    if position.debt_amount == 0 {
        return Ok(());
    }
    let anchor = position.last_checked_slot;
    let slots_elapsed = current_slot.saturating_sub(anchor);
    if slots_elapsed == 0 {
        return Ok(());
    }
    let debt = position.debt_amount as u128;
    let rate_bps = position.interest_rate as u128;
    let accrued = (debt * rate_bps * slots_elapsed as u128) / (SLOTS_PER_YEAR * 10_000);
    let accrued = accrued.min(u64::MAX as u128) as u64;
    if accrued > 0 {
        position.debt_amount = position
            .debt_amount
            .checked_add(accrued)
            .ok_or(ErrorCode::InvalidParameters)?;
        pool.total_debt = pool
            .total_debt
            .checked_add(accrued as u128)
            .ok_or(ErrorCode::InvalidParameters)?;
    }
    position.last_checked_slot = current_slot;
    if pool.total_liquidity > 0 {
        pool.utilization_rate =
            ((pool.total_debt * 10_000) / pool.total_liquidity) as u64;
    }
    Ok(())
}

/// Temporary state holding a pending borrow request until the LTV callback resolves.
#[account]
#[derive(InitSpace)]
pub struct PendingBorrow {
    pub borrower: Pubkey,
    pub amount: u64,
    pub computation_offset: u64,
    pub slot: u64,
}

/// Temporary state for a pending liquidation authorization.
#[account]
#[derive(InitSpace)]
pub struct PendingLiquidation {
    pub borrower: Pubkey,
    pub liquidator: Pubkey,
    pub computation_offset: u64,
    /// Slot when authorization was issued — proof expires at slot + 5.
    pub authorized_slot: u64,
    pub is_liquidatable: bool,
}

// ─────────────────────────────────────────────────────────────────────────────
// ENUMS
// ─────────────────────────────────────────────────────────────────────────────

#[derive(AnchorSerialize, AnchorDeserialize, Clone, PartialEq, Debug)]
pub enum CreditTier {
    Platinum = 0,
    Gold     = 1,
    Silver   = 2,
    Bronze   = 3,
    Unrated  = 4,
}

// ─────────────────────────────────────────────────────────────────────────────
// INSTRUCTION CONTEXTS
// ─────────────────────────────────────────────────────────────────────────────

#[derive(Accounts)]
pub struct InitPool<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(
        init,
        payer = authority,
        space = 8 + PoolState::INIT_SPACE,
        seeds = [b"pool_state"],
        bump,
    )]
    pub pool: Account<'info, PoolState>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Account<'info, MXEAccount>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitPoolVault<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"pool_state"], bump, has_one = authority)]
    pub pool: Account<'info, PoolState>,
    /// CHECK: Collateral mint — validated by token program during init
    pub collateral_mint: AccountInfo<'info>,
    #[account(
        mut,
        seeds = [b"pool", collateral_mint.key().as_ref()],
        bump,
    )]
    /// CHECK: Token account created by this instruction at the pool vault PDA
    pub pool_vault: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

// Computation definition initializer — one per circuit.
#[init_computation_definition_accounts("check_ltv", payer)]
#[derive(Accounts)]
pub struct InitCheckLtvCompDef<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut)]
    /// CHECK: comp_def_account checked by arcium program
    pub comp_def_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_mxe_lut_pda!(mxe_account.lut_offset_slot))]
    /// CHECK: address_lookup_table checked by arcium program
    pub address_lookup_table: UncheckedAccount<'info>,
    #[account(address = LUT_PROGRAM_ID)]
    /// CHECK: lut_program is the Address Lookup Table program
    pub lut_program: UncheckedAccount<'info>,
    pub arcium_program: Program<'info, Arcium>,
    pub system_program: Program<'info, System>,
}

#[init_computation_definition_accounts("check_health_factor", payer)]
#[derive(Accounts)]
pub struct InitCheckHealthFactorCompDef<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut)]
    /// CHECK: comp_def_account checked by arcium program
    pub comp_def_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_mxe_lut_pda!(mxe_account.lut_offset_slot))]
    /// CHECK: address_lookup_table checked by arcium program
    pub address_lookup_table: UncheckedAccount<'info>,
    #[account(address = LUT_PROGRAM_ID)]
    /// CHECK: lut_program is the Address Lookup Table program
    pub lut_program: UncheckedAccount<'info>,
    pub arcium_program: Program<'info, Arcium>,
    pub system_program: Program<'info, System>,
}

#[init_computation_definition_accounts("authorize_liquidation", payer)]
#[derive(Accounts)]
pub struct InitAuthorizeLiquidationCompDef<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut)]
    /// CHECK: comp_def_account checked by arcium program
    pub comp_def_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_mxe_lut_pda!(mxe_account.lut_offset_slot))]
    /// CHECK: address_lookup_table checked by arcium program
    pub address_lookup_table: UncheckedAccount<'info>,
    #[account(address = LUT_PROGRAM_ID)]
    /// CHECK: lut_program is the Address Lookup Table program
    pub lut_program: UncheckedAccount<'info>,
    pub arcium_program: Program<'info, Arcium>,
    pub system_program: Program<'info, System>,
}

#[init_computation_definition_accounts("compute_credit_score", payer)]
#[derive(Accounts)]
pub struct InitComputeCreditScoreCompDef<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut)]
    /// CHECK: comp_def_account checked by arcium program
    pub comp_def_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_mxe_lut_pda!(mxe_account.lut_offset_slot))]
    /// CHECK: address_lookup_table checked by arcium program
    pub address_lookup_table: UncheckedAccount<'info>,
    #[account(address = LUT_PROGRAM_ID)]
    /// CHECK: lut_program is the Address Lookup Table program
    pub lut_program: UncheckedAccount<'info>,
    pub arcium_program: Program<'info, Arcium>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct DepositCollateral<'info> {
    #[account(mut)]
    pub depositor: Signer<'info>,
    #[account(mut, seeds = [b"pool_state"], bump)]
    pub pool: Account<'info, PoolState>,
    #[account(
        init_if_needed,
        payer = depositor,
        space = 8 + UserPosition::INIT_SPACE,
        seeds = [b"position", depositor.key().as_ref()],
        bump,
    )]
    pub position: Account<'info, UserPosition>,
    /// CHECK: collateral mint for this deposit
    pub collateral_mint: AccountInfo<'info>,
    #[account(mut)]
    pub user_token_account: Account<'info, TokenAccount>,
    #[account(
        mut,
        seeds = [b"pool", collateral_mint.key().as_ref()],
        bump,
    )]
    pub pool_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[queue_computation_accounts("check_ltv", payer)]
#[derive(Accounts)]
#[instruction(computation_offset: u64)]
pub struct QueueHealthCheck<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"pool_state"], bump)]
    pub pool: Box<Account<'info, PoolState>>,
    #[account(seeds = [b"position", payer.key().as_ref()], bump)]
    pub position: Box<Account<'info, UserPosition>>,
    #[account(mut, seeds = [b"pool", position.collateral_mint.as_ref()], bump)]
    pub pool_vault: Account<'info, TokenAccount>,
    #[account(mut,
        constraint = user_token_account.mint == position.collateral_mint,
        constraint = user_token_account.owner == payer.key(),
    )]
    pub user_token_account: Account<'info, TokenAccount>,
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + PendingBorrow::INIT_SPACE,
        seeds = [b"health_check", payer.key().as_ref()],
        bump,
    )]
    pub health_check_state: Box<Account<'info, PendingBorrow>>,
    #[account(
        init_if_needed,
        space = 9,
        payer = payer,
        seeds = [&SIGN_PDA_SEED],
        bump,
        address = derive_sign_pda!(),
    )]
    pub sign_pda_account: Box<Account<'info, ArciumSignerAccount>>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut, address = derive_mempool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: mempool_account checked by arcium program
    pub mempool_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_execpool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: executing_pool checked by arcium program
    pub executing_pool: UncheckedAccount<'info>,
    #[account(mut, address = derive_comp_pda!(computation_offset, mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_CHECK_LTV))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,
    #[account(mut, address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Box<Account<'info, Cluster>>,
    #[account(mut, address = ARCIUM_FEE_POOL_ACCOUNT_ADDRESS)]
    pub pool_account: Box<Account<'info, FeePool>>,
    #[account(mut, address = ARCIUM_CLOCK_ACCOUNT_ADDRESS)]
    pub clock_account: Box<Account<'info, ClockAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub arcium_program: Program<'info, Arcium>,
}

#[queue_computation_accounts("check_ltv", payer)]
#[derive(Accounts)]
#[instruction(computation_offset: u64)]
pub struct QueueCheckLtv<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub borrower: Signer<'info>,
    #[account(seeds = [b"pool_state"], bump)]
    pub pool: Box<Account<'info, PoolState>>,
    #[account(seeds = [b"position", borrower.key().as_ref()], bump)]
    pub position: Box<Account<'info, UserPosition>>,
    #[account(mut, seeds = [b"pool", position.collateral_mint.as_ref()], bump)]
    pub pool_vault: Account<'info, TokenAccount>,
    #[account(mut,
        constraint = user_token_account.mint == position.collateral_mint,
        constraint = user_token_account.owner == borrower.key(),
    )]
    pub user_token_account: Account<'info, TokenAccount>,
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + PendingBorrow::INIT_SPACE,
        seeds = [b"pending_borrow", borrower.key().as_ref()],
        bump,
    )]
    pub pending_borrow: Box<Account<'info, PendingBorrow>>,
    #[account(
        init_if_needed,
        space = 9,
        payer = payer,
        seeds = [&SIGN_PDA_SEED],
        bump,
        address = derive_sign_pda!(),
    )]
    pub sign_pda_account: Box<Account<'info, ArciumSignerAccount>>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut, address = derive_mempool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: mempool_account checked by arcium program
    pub mempool_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_execpool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: executing_pool checked by arcium program
    pub executing_pool: UncheckedAccount<'info>,
    #[account(mut, address = derive_comp_pda!(computation_offset, mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_CHECK_LTV))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,
    #[account(mut, address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Box<Account<'info, Cluster>>,
    #[account(mut, address = ARCIUM_FEE_POOL_ACCOUNT_ADDRESS)]
    pub pool_account: Box<Account<'info, FeePool>>,
    #[account(mut, address = ARCIUM_CLOCK_ACCOUNT_ADDRESS)]
    pub clock_account: Box<Account<'info, ClockAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub arcium_program: Program<'info, Arcium>,
}

#[callback_accounts("check_ltv")]
#[derive(Accounts)]
pub struct CheckLtvCallback<'info> {
    pub arcium_program: Program<'info, Arcium>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_CHECK_LTV))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Box<Account<'info, Cluster>>,
    #[account(address = ::anchor_lang::solana_program::sysvar::instructions::ID)]
    /// CHECK: instructions_sysvar checked by account constraint
    pub instructions_sysvar: AccountInfo<'info>,
    // Custom accounts passed through callback_ix()
    #[account(mut)]
    pub pending_borrow: Box<Account<'info, PendingBorrow>>,
    #[account(mut)]
    pub position: Box<Account<'info, UserPosition>>,
    #[account(mut, seeds = [b"pool_state"], bump)]
    pub pool: Box<Account<'info, PoolState>>,
    #[account(mut, seeds = [b"pool", position.collateral_mint.as_ref()], bump)]
    pub pool_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub user_token_account: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[queue_computation_accounts("authorize_liquidation", payer)]
#[derive(Accounts)]
#[instruction(computation_offset: u64)]
pub struct QueueAuthorizeLiquidation<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub liquidator: Signer<'info>,
    #[account(seeds = [b"pool_state"], bump)]
    pub pool: Box<Account<'info, PoolState>>,
    #[account(seeds = [b"position", borrower_position.owner.as_ref()], bump)]
    pub borrower_position: Box<Account<'info, UserPosition>>,
    #[account(
        init,
        payer = payer,
        space = 8 + PendingLiquidation::INIT_SPACE,
        seeds = [b"pending_liq", borrower_position.owner.as_ref()],
        bump,
    )]
    pub pending_liquidation: Box<Account<'info, PendingLiquidation>>,
    #[account(
        init_if_needed,
        space = 9,
        payer = payer,
        seeds = [&SIGN_PDA_SEED],
        bump,
        address = derive_sign_pda!(),
    )]
    pub sign_pda_account: Box<Account<'info, ArciumSignerAccount>>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut, address = derive_mempool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: mempool_account checked by arcium program
    pub mempool_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_execpool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: executing_pool checked by arcium program
    pub executing_pool: UncheckedAccount<'info>,
    #[account(mut, address = derive_comp_pda!(computation_offset, mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_AUTHORIZE_LIQUIDATION))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,
    #[account(mut, address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Box<Account<'info, Cluster>>,
    #[account(mut, address = ARCIUM_FEE_POOL_ACCOUNT_ADDRESS)]
    pub pool_account: Box<Account<'info, FeePool>>,
    #[account(mut, address = ARCIUM_CLOCK_ACCOUNT_ADDRESS)]
    pub clock_account: Box<Account<'info, ClockAccount>>,
    pub system_program: Program<'info, System>,
    pub arcium_program: Program<'info, Arcium>,
}

#[callback_accounts("authorize_liquidation")]
#[derive(Accounts)]
pub struct AuthorizeLiquidationCallback<'info> {
    pub arcium_program: Program<'info, Arcium>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_AUTHORIZE_LIQUIDATION))]
    pub comp_def_account: Account<'info, ComputationDefinitionAccount>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Account<'info, MXEAccount>,
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Account<'info, Cluster>,
    #[account(address = ::anchor_lang::solana_program::sysvar::instructions::ID)]
    /// CHECK: instructions_sysvar checked by account constraint
    pub instructions_sysvar: AccountInfo<'info>,
    #[account(mut)]
    pub pending_liquidation: Account<'info, PendingLiquidation>,
}

#[derive(Accounts)]
pub struct Liquidate<'info> {
    pub liquidator: Signer<'info>,
    #[account(
        seeds = [b"pending_liq", position.owner.as_ref()],
        bump,
    )]
    pub pending_liquidation: Account<'info, PendingLiquidation>,
    #[account(mut, seeds = [b"position", position.owner.as_ref()], bump)]
    pub position: Account<'info, UserPosition>,
    #[account(mut, seeds = [b"pool_state"], bump)]
    pub pool: Account<'info, PoolState>,
    #[account(
        mut,
        seeds = [b"pool", position.collateral_mint.as_ref()],
        bump,
    )]
    pub pool_vault: Account<'info, TokenAccount>,
    #[account(
        mut,
        constraint = liquidator_token_account.mint == position.collateral_mint,
        constraint = liquidator_token_account.owner == liquidator.key(),
    )]
    pub liquidator_token_account: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Repay<'info> {
    pub repayer: Signer<'info>,
    #[account(mut, seeds = [b"position", repayer.key().as_ref()], bump)]
    pub position: Account<'info, UserPosition>,
    #[account(mut, seeds = [b"pool_state"], bump)]
    pub pool: Account<'info, PoolState>,
    #[account(mut)]
    pub user_token_account: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"pool", position.collateral_mint.as_ref()], bump)]
    pub pool_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct WithdrawCollateral<'info> {
    pub withdrawer: Signer<'info>,
    #[account(mut, seeds = [b"position", withdrawer.key().as_ref()], bump)]
    pub position: Account<'info, UserPosition>,
    #[account(mut, seeds = [b"pool_state"], bump)]
    pub pool: Account<'info, PoolState>,
    #[account(mut)]
    pub user_token_account: Account<'info, TokenAccount>,
    #[account(mut, seeds = [b"pool", position.collateral_mint.as_ref()], bump)]
    pub pool_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
}

#[queue_computation_accounts("compute_credit_score", payer)]
#[derive(Accounts)]
#[instruction(computation_offset: u64)]
pub struct QueueComputeCreditScore<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"position", payer.key().as_ref()], bump)]
    pub position: Box<Account<'info, UserPosition>>,
    #[account(
        init_if_needed,
        space = 9,
        payer = payer,
        seeds = [&SIGN_PDA_SEED],
        bump,
        address = derive_sign_pda!(),
    )]
    pub sign_pda_account: Box<Account<'info, ArciumSignerAccount>>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Box<Account<'info, MXEAccount>>,
    #[account(mut, address = derive_mempool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: mempool_account checked by arcium program
    pub mempool_account: UncheckedAccount<'info>,
    #[account(mut, address = derive_execpool_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: executing_pool checked by arcium program
    pub executing_pool: UncheckedAccount<'info>,
    #[account(mut, address = derive_comp_pda!(computation_offset, mxe_account, ErrorCode::ClusterNotSet))]
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_COMPUTE_CREDIT_SCORE))]
    pub comp_def_account: Box<Account<'info, ComputationDefinitionAccount>>,
    #[account(mut, address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Box<Account<'info, Cluster>>,
    #[account(mut, address = ARCIUM_FEE_POOL_ACCOUNT_ADDRESS)]
    pub pool_account: Box<Account<'info, FeePool>>,
    #[account(mut, address = ARCIUM_CLOCK_ACCOUNT_ADDRESS)]
    pub clock_account: Box<Account<'info, ClockAccount>>,
    pub system_program: Program<'info, System>,
    pub arcium_program: Program<'info, Arcium>,
}

#[callback_accounts("compute_credit_score")]
#[derive(Accounts)]
pub struct ComputeCreditScoreCallback<'info> {
    pub arcium_program: Program<'info, Arcium>,
    #[account(address = derive_comp_def_pda!(COMP_DEF_OFFSET_COMPUTE_CREDIT_SCORE))]
    pub comp_def_account: Account<'info, ComputationDefinitionAccount>,
    #[account(address = derive_mxe_pda!())]
    pub mxe_account: Account<'info, MXEAccount>,
    /// CHECK: computation_account checked by arcium program
    pub computation_account: UncheckedAccount<'info>,
    #[account(address = derive_cluster_pda!(mxe_account, ErrorCode::ClusterNotSet))]
    pub cluster_account: Account<'info, Cluster>,
    #[account(address = ::anchor_lang::solana_program::sysvar::instructions::ID)]
    /// CHECK: instructions_sysvar checked by account constraint
    pub instructions_sysvar: AccountInfo<'info>,
    #[account(mut)]
    pub position: Account<'info, UserPosition>,
}

#[derive(Accounts)]
pub struct SetAutoRepay<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [b"position", user.key().as_ref()], bump)]
    pub position: Account<'info, UserPosition>,
}

#[derive(Accounts)]
pub struct AdminAction<'info> {
    pub authority: Signer<'info>,
    #[account(mut, seeds = [b"pool_state"], bump)]
    pub pool: Account<'info, PoolState>,
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENTS
// ─────────────────────────────────────────────────────────────────────────────

#[event]
pub struct CollateralDepositedEvent {
    pub user: Pubkey,
    pub amount: u64,
    pub commitment: [u8; 32],
}

#[event]
pub struct BorrowExecutedEvent {
    pub user: Pubkey,
    pub amount: u64,
    pub rate: u64,
    pub ltv_tier: u8,
}

#[event]
pub struct RepaymentEvent {
    pub user: Pubkey,
    pub amount: u64,
    pub remaining_debt: u64,
}

#[event]
pub struct WithdrawalEvent {
    pub user: Pubkey,
    pub amount: u64,
}

/// Emitted after every MXE health check. The OpenClaw Monitor Skill
/// subscribes to this event to drive alerts and auto-repay logic.
#[event]
pub struct HealthStatusUpdatedEvent {
    pub user: Pubkey,
    /// 0=Healthy, 1=Warning, 2=Danger, 3=Critical — no raw values revealed.
    pub health_tier: u8,
    pub slot: u64,
}

#[event]
pub struct LiquidationAuthorizedEvent {
    pub borrower: Pubkey,
    pub liquidator: Pubkey,
    pub is_liquidatable: bool,
    pub computation_slot: u64,
}

#[event]
pub struct LiquidationExecutedEvent {
    pub borrower: Pubkey,
    pub liquidator: Pubkey,
    pub debt_repaid: u64,
    pub collateral_seized: u64,
}

#[event]
pub struct CreditTierUpdatedEvent {
    pub user: Pubkey,
    /// 0=Platinum, 1=Gold, 2=Silver, 3=Bronze, 4=Unrated
    pub new_tier: u8,
}

// ─────────────────────────────────────────────────────────────────────────────
// ERROR CODES
// ─────────────────────────────────────────────────────────────────────────────

#[error_code]
pub enum ErrorCode {
    #[msg("Submitted Arcium ZK proof is malformed or fails verification")]
    InvalidArciumProof = 6001,
    #[msg("Liquidation authorization proof has expired (slot window passed)")]
    ProofExpired = 6002,
    #[msg("Requested loan would exceed critical LTV threshold")]
    LtvExceeded = 6003,
    #[msg("Position is not below liquidation threshold per MXE proof")]
    NotLiquidatable = 6004,
    #[msg("Pool does not have sufficient liquidity for the requested loan")]
    InsufficientLiquidity = 6005,
    #[msg("No open position found for this user")]
    PositionNotFound = 6006,
    #[msg("Protocol is paused — no new operations permitted")]
    PoolPaused = 6007,
    #[msg("Unauthorized — caller does not have permission for this action")]
    Unauthorized = 6008,
    #[msg("Invalid parameters")]
    InvalidParameters = 6009,
    #[msg("MPC cluster not set on MXE account")]
    ClusterNotSet = 6010,
}
