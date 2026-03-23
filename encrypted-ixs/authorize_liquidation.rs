use arcis::*;

/// Liquidation Authorization Circuit
///
/// Determines whether a position is eligible for liquidation and, if so,
/// computes the exact debt to repay and collateral to seize.
///
/// MEV Prevention Design:
/// - The position's collateral/debt values remain encrypted throughout.
/// - Only `is_liquidatable` (bool) is publicly revealed.
/// - The liquidation amounts (debt_to_repay, collateral_to_seize) are
///   re-encrypted *only* for the authorized liquidator's public key.
/// - External observers learn nothing about position size until the 5-slot
///   authorization window closes and the actual `liquidate` tx is submitted.
///
/// This breaks front-running: you cannot estimate liquidation profit without
/// decrypting the amounts, which requires the liquidator's private key.
#[encrypted]
mod circuits {
    use arcis::*;

    pub struct LiquidationInputs {
        /// Total collateral value in USD scaled by 1e6.
        collateral_usd: u128,
        /// Total outstanding debt in USD scaled by 1e6.
        debt_usd: u128,
        /// Critical LTV threshold (e.g., 85 = 85%).
        ltv_critical_threshold: u32,
        /// Liquidation bonus percentage (e.g., 5 = 5% bonus).
        liquidation_bonus: u32,
        /// Fraction of debt to repay in one liquidation (e.g., 50 = 50%).
        max_liquidation_pct: u32,
    }

    /// Sealed to the authorized liquidator. Contains the exact amounts
    /// needed to profitably execute the liquidation.
    pub struct LiquidationAmounts {
        /// Amount of debt token to repay (USD scaled by 1e6).
        debt_to_repay: u128,
        /// Amount of collateral token to seize (USD scaled by 1e6, includes bonus).
        collateral_to_seize: u128,
    }

    /// Returns:
    ///   - `is_liquidatable: bool` — revealed publicly (the contract needs this)
    ///   - `Enc<Shared, LiquidationAmounts>` — sealed to the authorized liquidator
    ///
    /// The liquidator decrypts `LiquidationAmounts` off-chain using their private
    /// key and submits the actual u64 amounts to the `liquidate` instruction.
    #[instruction]
    pub fn authorize_liquidation(
        inputs: Enc<Shared, LiquidationInputs>,
        liquidator: Shared,
    ) -> (bool, Enc<Shared, LiquidationAmounts>) {
        let inp = inputs.to_arcis();

        // Compute current LTV percentage
        let is_zero_collateral = inp.collateral_usd == 0u128;
        let safe_collateral = if is_zero_collateral { 1u128 } else { inp.collateral_usd };
        let ltv_pct = inp.debt_usd * 100u128 / safe_collateral;

        let critical_u128 = inp.ltv_critical_threshold as u128;
        let is_liquidatable_secret = ltv_pct >= critical_u128;

        // Compute how much debt to repay (up to max_liquidation_pct of total debt).
        let max_pct_u128 = inp.max_liquidation_pct as u128;
        let debt_to_repay = inp.debt_usd * max_pct_u128 / 100u128;

        // Compute collateral to seize: debt_to_repay + liquidation_bonus.
        let bonus_pct = inp.liquidation_bonus as u128;
        let collateral_to_seize = debt_to_repay * (100u128 + bonus_pct) / 100u128;

        // If not liquidatable, zero out the amounts to avoid leaking data.
        let is_liq_u128 = is_liquidatable_secret as u128;
        let safe_debt_amount = debt_to_repay * is_liq_u128;
        let safe_collateral_amount = collateral_to_seize * is_liq_u128;

        let amounts = LiquidationAmounts {
            debt_to_repay: safe_debt_amount,
            collateral_to_seize: safe_collateral_amount,
        };

        // Reveal is_liquidatable publicly (needed by smart contract).
        let is_liq_public = is_liquidatable_secret.reveal();

        // Seal the amounts to the authorized liquidator's public key.
        // No one else can read these values — not even ARX nodes.
        let sealed_amounts = liquidator.from_arcis(amounts);

        (is_liq_public, sealed_amounts)
    }
}
