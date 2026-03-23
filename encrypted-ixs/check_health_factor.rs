use arcis::*;

/// Health Factor Circuit
///
/// Computes the full weighted health factor from multiple collateral assets.
/// Used by the OpenClaw Monitor Skill every 30 seconds.
///
/// Health Factor = Σ(collateral_i × liquidation_threshold_i) / total_debt
/// Scaled by 10000 internally so HF 1.5 = 15000.
///
/// Only a tier enum is revealed — raw HF and position values stay in MPC.
#[encrypted]
mod circuits {
    use arcis::*;

    // Maximum number of collateral asset types supported.
    // Fixed size required for MPC circuits (no dynamic allocation).
    const MAX_ASSETS: usize = 5;

    pub struct HealthFactorInputs {
        /// Collateral values in USD scaled by 1e6. Zero-pad unused slots.
        collateral_values: [u128; MAX_ASSETS],
        /// Per-asset liquidation threshold percentages (e.g., 80 = 80%).
        /// Public protocol parameters included here for MPC access.
        liq_thresholds: [u32; MAX_ASSETS],
        /// Total debt across all borrow positions, USD scaled by 1e6.
        total_debt_usd: u128,
    }

    /// Returns a publicly revealed health tier:
    ///   0 = Healthy   (HF >= 1.5)
    ///   1 = Warning   (1.3 <= HF < 1.5)
    ///   2 = Danger    (1.1 <= HF < 1.3)
    ///   3 = Critical  (HF < 1.1)
    ///
    /// Raw health factor value never leaves the MXE.
    #[instruction]
    pub fn check_health_factor(inputs: Enc<Shared, HealthFactorInputs>) -> u8 {
        let inp = inputs.to_arcis();

        // Compute weighted collateral: Σ(val_i × threshold_i / 100)
        // Loop over fixed-size array — all iterations always execute in MPC.
        let mut weighted_collateral = 0u128;
        for i in 0..MAX_ASSETS {
            let threshold_u128 = inp.liq_thresholds[i] as u128;
            let weighted = inp.collateral_values[i] * threshold_u128 / 100u128;
            weighted_collateral += weighted;
        }

        // HF scaled by 10000: HF 1.5 → 15000, HF 1.0 → 10000.
        // Guard against zero debt to avoid division-by-zero.
        let is_zero_debt = inp.total_debt_usd == 0u128;
        let safe_debt = if is_zero_debt { 1u128 } else { inp.total_debt_usd };
        let is_no_debt_flag = is_zero_debt as u128;

        // When there is no debt, health factor is conceptually infinite (max u128).
        // We use 99999u128 to represent "perfectly healthy with no debt".
        let hf_scaled = if is_zero_debt {
            99999u128
        } else {
            weighted_collateral * 10000u128 / safe_debt
        };
        // Silence unused warning from the safe_debt / is_no_debt_flag usage pattern.
        let _ = is_no_debt_flag;

        // Tier boundaries (HF × 10000):
        //   < 11000  → Critical (HF < 1.1)
        //   < 13000  → Danger   (HF < 1.3)
        //   < 15000  → Warning  (HF < 1.5)
        //   >= 15000 → Healthy
        let is_critical = (hf_scaled < 11000u128) as u8;
        let is_danger   = (hf_scaled < 13000u128) as u8;
        let is_warning  = (hf_scaled < 15000u128) as u8;

        // Derive tier using arithmetic to avoid branching on secret values:
        //   Critical: is_critical=1 → 3
        //   Danger:   is_critical=0, is_danger=1 → 2
        //   Warning:  is_critical=0, is_danger=0, is_warning=1 → 1
        //   Healthy:  all 0 → 0
        let not_critical = 1u8 - is_critical;
        let not_danger   = 1u8 - is_danger;

        let tier: u8 = is_critical * 3u8
            + not_critical * is_danger * 2u8
            + not_critical * not_danger * is_warning * 1u8;

        tier.reveal()
    }
}
