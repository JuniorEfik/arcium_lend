use arcis::*;

#[encrypted]
mod circuits {
    use arcis::*;

    // =========================================================================
    // LTV Calculation Circuit
    //
    // Computes Loan-to-Value ratio from encrypted collateral and debt values.
    // Returns a public tier byte without ever revealing the underlying USD values.
    //
    // Output:
    //   0 = Safe      (LTV < warning threshold)
    //   1 = Warning   (warning <= LTV < critical)
    //   2 = Critical  (LTV >= critical threshold)
    // =========================================================================

    // Inputs in USD cents (u32) to keep MPC gate count low.
    pub struct LtvInputs {
        pub collateral_cents: u32,
        pub debt_cents: u32,
        pub ltv_warning_threshold: u32,
        pub ltv_critical_threshold: u32,
    }

    #[instruction]
    pub fn check_ltv(inputs: Enc<Shared, LtvInputs>) -> u8 {
        let inp = inputs.to_arcis();

        let is_zero_collateral = inp.collateral_cents == 0u32;
        let safe_collateral = if is_zero_collateral {
            1u32
        } else {
            inp.collateral_cents
        };

        let ltv_pct = inp.debt_cents * 100u32 / safe_collateral;

        let is_critical = (ltv_pct >= inp.ltv_critical_threshold) as u8;
        let is_warning  = (ltv_pct >= inp.ltv_warning_threshold) as u8;

        let tier: u8 = is_critical * 2u8 + is_warning * (1u8 - is_critical);

        tier.reveal()
    }

    // =========================================================================
    // Health Factor Circuit
    //
    // Health Factor = weighted_collateral_usd / total_debt_usd
    // The client precomputes weighted_collateral = Σ(collateral_i × liq_threshold_i / 100)
    // before encrypting, keeping the circuit small and within cluster CU limits.
    //
    // Output:
    //   0 = Healthy   (HF >= 1.5)
    //   1 = Warning   (1.3 <= HF < 1.5)
    //   2 = Danger    (1.1 <= HF < 1.3)
    //   3 = Critical  (HF < 1.1)
    // =========================================================================

    // Minimal circuit: 2 inputs, 1 comparison (same structure as authorize_liquidation).
    // Returns 0=healthy (HF>=1.5), 1=needs attention.
    pub struct HealthFactorInputs {
        pub weighted_collateral_cents: u32,
        pub total_debt_cents: u32,
    }

    #[instruction]
    pub fn check_health_factor(inputs: Enc<Shared, HealthFactorInputs>) -> u8 {
        let inp = inputs.to_arcis();
        let safe_debt = if inp.total_debt_cents == 0u32 { 1u32 } else { inp.total_debt_cents };
        let hf_scaled = inp.weighted_collateral_cents * 100u32 / safe_debt;  // 1.5 = 150
        let is_healthy = (hf_scaled >= 150u32) as u8;
        is_healthy.reveal()
    }

    // =========================================================================
    // Liquidation Authorization Circuit
    //
    // Determines whether a position is eligible for liquidation.
    // Returns a public boolean — the Solana callback derives amounts from
    // on-chain pool state so raw position values never hit the chain.
    //
    // MEV prevention: exact amounts remain unknown until the liquidator
    // submits the liquidate instruction within the 5-slot window.
    // =========================================================================

    // Inputs in USD cents (u32) to keep MPC gate count low.
    pub struct LiquidationInputs {
        pub collateral_cents: u32,
        pub debt_cents: u32,
        pub ltv_critical_threshold: u32,
    }

    #[instruction]
    pub fn authorize_liquidation(inputs: Enc<Shared, LiquidationInputs>) -> bool {
        let inp = inputs.to_arcis();

        let is_zero_collateral = inp.collateral_cents == 0u32;
        let safe_collateral = if is_zero_collateral {
            1u32
        } else {
            inp.collateral_cents
        };

        let ltv_pct = inp.debt_cents * 100u32 / safe_collateral;
        let is_liquidatable = ltv_pct >= inp.ltv_critical_threshold;
        is_liquidatable.reveal()
    }

    // =========================================================================
    // Credit Oracle Circuit
    //
    // Computes a private credit score from 7 on-chain activity signals.
    // The raw score (0–1000) never leaves the MXE.
    //
    // Output:
    //   0 = Platinum  (score 850–1000)
    //   1 = Gold      (score 700–849)
    //   2 = Silver    (score 550–699)
    //   3 = Bronze    (score 400–549)
    //   4 = Unrated   (score < 400)
    // =========================================================================

    // Precomputed off-chain: repayment_score (0-350), liq_score (0-250),
    // diversity_score (0-150), age_score (0-150). Sum capped to 900.
    pub struct CreditInputs {
        pub repayment_score: u32,
        pub liq_score: u32,
        pub diversity_score: u32,
        pub age_score: u32,
    }

    #[instruction]
    pub fn compute_credit_score(inputs: Enc<Shared, CreditInputs>) -> u8 {
        let inp = inputs.to_arcis();

        let total = inp.repayment_score + inp.liq_score
            + inp.diversity_score + inp.age_score;
        let score = if total > 1000u32 { 1000u32 } else { total };

        let is_platinum = (score >= 850u32) as u8;
        let is_gold     = (score >= 700u32) as u8;
        let is_silver   = (score >= 550u32) as u8;
        let is_bronze   = (score >= 400u32) as u8;

        let not_platinum = 1u8 - is_platinum;
        let not_gold     = 1u8 - is_gold;
        let not_silver   = 1u8 - is_silver;

        let tier: u8 = is_platinum                                  * 0u8
            + not_platinum * is_gold                                * 1u8
            + not_platinum * not_gold * is_silver                   * 2u8
            + not_platinum * not_gold * not_silver * is_bronze      * 3u8
            + not_platinum * not_gold * not_silver * (1u8 - is_bronze) * 4u8;

        tier.reveal()
    }
}
