use arcis::*;

/// Credit Oracle Circuit
///
/// Computes a private credit score from on-chain activity signals.
/// Called weekly by the OpenClaw Credit Oracle Skill.
///
/// Privacy guarantee: The raw score (0–1000) and all constituent signals
/// are computed inside the MXE and never exposed. Only the resulting
/// CreditTier label (0–4) is publicly revealed, allowing smart contracts
/// to set personalized interest rates without learning the user's history.
///
/// Score Weights (per project spec):
///   35% — Repayment history
///   25% — Liquidation count (inverted: fewer = better)
///   15% — Collateral diversity
///   15% — Position age
///   10% — Wallet age & volume
#[encrypted]
mod circuits {
    use arcis::*;

    pub struct CreditInputs {
        /// Number of on-time repayments in past 12 months (capped at 50).
        repayment_count: u32,
        /// Number of late or missed repayments in past 12 months.
        late_repayment_count: u32,
        /// Number of liquidation events in past 12 months (0=best).
        liquidation_count: u32,
        /// Number of distinct collateral asset types used.
        collateral_diversity: u32,
        /// Total days the user has maintained open positions.
        position_age_days: u32,
        /// Wallet age in days.
        wallet_age_days: u32,
        /// Total transaction volume in USD (scaled by 1e3), capped at 1,000,000.
        tx_volume_usd_k: u32,
    }

    /// Returns a publicly revealed tier byte:
    ///   0 = Platinum  (score 850–1000, rate –1.5%)
    ///   1 = Gold      (score 700–849,  rate –0.75%)
    ///   2 = Silver    (score 550–699,  base rate)
    ///   3 = Bronze    (score 400–549,  rate +0.5%)
    ///   4 = Unrated   (score < 400,    rate +1.0%)
    ///
    /// Raw score never leaves the MXE.
    #[instruction]
    pub fn compute_credit_score(inputs: Enc<Shared, CreditInputs>) -> u8 {
        let inp = inputs.to_arcis();

        // ── Repayment History Component (35% weight, max 350 points) ──────────
        // Formula: (on_time / (on_time + late + 1)) * 350 * repayment_count_factor
        let total_repayments = inp.repayment_count + inp.late_repayment_count + 1u32;
        let repayment_ratio = inp.repayment_count * 1000u32 / total_repayments;
        // Scale: perfect ratio (1000) = 350 pts, zero = 0 pts.
        let repayment_score = repayment_ratio * 350u32 / 1000u32;

        // ── Liquidation Penalty Component (25% weight, max 250 points) ────────
        // 0 liquidations = 250 pts; each liquidation deducts 83 pts (floor 0).
        let liq_penalty = (inp.liquidation_count * 83u32).min(250u32);
        let liq_score = 250u32 - liq_penalty;

        // ── Collateral Diversity (15% weight, max 150 points) ─────────────────
        // 1 asset = 50 pts, 2 = 100 pts, 3+ = 150 pts.
        let diversity_capped = inp.collateral_diversity.min(3u32);
        let diversity_score = diversity_capped * 50u32;

        // ── Position Age (15% weight, max 150 points) ─────────────────────────
        // 1 day = 1 pt, capped at 150 (5 months continuous usage).
        let age_score = inp.position_age_days.min(150u32);

        // ── Wallet Age & Volume (10% weight, max 100 points) ──────────────────
        // 50 pts for wallet age (capped at 1 year = 365 days → 50 pts).
        // 50 pts for tx volume (capped at 100k USD).
        let wallet_age_score = (inp.wallet_age_days * 50u32 / 365u32).min(50u32);
        let volume_score     = (inp.tx_volume_usd_k / 2000u32).min(50u32);

        // ── Total Score (0–1000) ───────────────────────────────────────────────
        let total_score = repayment_score + liq_score + diversity_score
            + age_score + wallet_age_score + volume_score;

        // Clamp to [0, 1000] — arithmetic overflow guard.
        let score = total_score.min(1000u32);

        // ── Map to Tier ────────────────────────────────────────────────────────
        let is_platinum = (score >= 850u32) as u8;
        let is_gold     = (score >= 700u32) as u8;
        let is_silver   = (score >= 550u32) as u8;
        let is_bronze   = (score >= 400u32) as u8;

        // Arithmetic tier selection without branching on secret value:
        //   Platinum: 0 (is_platinum=1)
        //   Gold:     1 (is_platinum=0, is_gold=1)
        //   Silver:   2 (is_gold=0, is_silver=1)
        //   Bronze:   3 (is_silver=0, is_bronze=1)
        //   Unrated:  4 (is_bronze=0)
        let not_platinum = 1u8 - is_platinum;
        let not_gold     = 1u8 - is_gold;
        let not_silver   = 1u8 - is_silver;
        let not_bronze   = 1u8 - is_bronze;

        let tier: u8 = is_platinum       * 0u8
            + not_platinum * is_gold     * 1u8
            + not_gold     * is_silver   * 2u8
            + not_silver   * is_bronze   * 3u8
            + not_bronze   * not_platinum * 4u8;

        // Reveal only the tier label. Raw score stays in MPC.
        tier.reveal()
    }
}
