use arcis::*;

/// LTV Calculation Circuit
///
/// Computes Loan-to-Value ratio from encrypted collateral and debt values.
/// Outputs a public tier enum (0=Safe, 1=Warning, 2=Critical) without
/// ever revealing the underlying USD values to any party.
///
/// All arithmetic runs on secret shares distributed across ARX nodes.
/// No single node learns the collateral or debt amount.
#[encrypted]
mod circuits {
    use arcis::*;

    /// Client encrypts these values together using the shared MXE key.
    /// The thresholds are public protocol params but included in the encrypted
    /// struct so they are processed inside the MPC environment without leakage.
    pub struct LtvInputs {
        /// Total collateral value in USD, scaled by 1e6.
        collateral_usd: u128,
        /// Total outstanding debt in USD, scaled by 1e6.
        debt_usd: u128,
        /// Warning LTV percentage (e.g., 75 = 75%).
        ltv_warning_threshold: u32,
        /// Critical LTV percentage (e.g., 85 = 85%).
        ltv_critical_threshold: u32,
    }

    /// Returns a publicly revealed tier byte:
    ///   0 = Safe      (LTV < warning threshold)
    ///   1 = Warning   (warning <= LTV < critical)
    ///   2 = Critical  (LTV >= critical threshold)
    ///
    /// The raw LTV percentage never leaves the MXE.
    #[instruction]
    pub fn check_ltv(inputs: Enc<Shared, LtvInputs>) -> u8 {
        let inp = inputs.to_arcis();

        // Guard against zero collateral — return Critical tier immediately.
        // Both branches execute in MPC; the condition selects the result.
        let is_zero_collateral = inp.collateral_usd == 0u128;
        let safe_collateral = if is_zero_collateral {
            1u128
        } else {
            inp.collateral_usd
        };

        // Compute LTV as integer percentage (0–100+).
        // All operations are on secret shares — nodes never see plaintext.
        let ltv_pct = inp.debt_usd * 100u128 / safe_collateral;

        // Convert thresholds to u128 for comparison.
        let warning_u128 = inp.ltv_warning_threshold as u128;
        let critical_u128 = inp.ltv_critical_threshold as u128;

        // Compute comparison flags as secret u8 (0 or 1).
        // We avoid if/else on secret conditions by using arithmetic.
        let is_critical = (ltv_pct >= critical_u128) as u8;
        let is_warning  = (ltv_pct >= warning_u128)  as u8;

        // Derive tier without branching on secret values:
        //   is_critical=1 → 2 * 1 + anything = 2 (Critical)
        //   is_critical=0, is_warning=1 → 0 + 1 = 1 (Warning)
        //   is_critical=0, is_warning=0 → 0 + 0 = 0 (Safe)
        let tier: u8 = is_critical * 2u8 + is_warning * (1u8 - is_critical);

        // Reveal the tier byte publicly. The underlying ltv_pct stays secret.
        tier.reveal()
    }
}
