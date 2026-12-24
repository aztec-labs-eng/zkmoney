use aztec::protocol::{abis::gas_settings::GasSettings, traits::{Deserialize, Serialize}};
use std::meta::derive;

/// Gas of a whole tx, in both dimensions. The value itself is an `#[abi(tag)]` global in main.nr, where such a
/// global has to live.
#[derive(Deserialize, Eq, Serialize)]
pub struct TxGas {
    pub da_gas: u32,
    pub l2_gas: u32,
}

/// The most fee juice a tx with these settings can cost its fee payer. `gas_limits` bounds the whole tx, teardown
/// included. A priority fee goes to the block producer, so none is sponsored.
pub fn max_fee(settings: GasSettings) -> u128 {
    let tip = settings.max_priority_fees_per_gas;
    assert(
        (tip.fee_per_da_gas == 0) & (tip.fee_per_l2_gas == 0),
        "sponsored txs carry no priority fee",
    );
    let gas = settings.gas_limits;
    (gas.da_gas as u128) * settings.max_fees_per_gas.fee_per_da_gas
        + (gas.l2_gas as u128) * settings.max_fees_per_gas.fee_per_l2_gas
}

/// Whether the settings declare at most `gas` for the whole tx.
pub fn gas_within(settings: GasSettings, gas: TxGas) -> bool {
    let declared = settings.gas_limits;
    (declared.da_gas <= gas.da_gas) & (declared.l2_gas <= gas.l2_gas)
}

mod test {
    use super::{gas_within, max_fee, TxGas};
    use aztec::protocol::abis::{gas::Gas, gas_fees::GasFees, gas_settings::GasSettings};

    fn settings(limits: Gas, teardown: Gas, tip: GasFees) -> GasSettings {
        GasSettings::new(limits, teardown, GasFees::new(3, 5), tip)
    }

    #[test]
    fn the_max_fee_prices_each_dimension() {
        let fee = max_fee(
            settings(Gas::new(100, 1000), Gas::new(0, 0), GasFees::new(0, 0)),
        );
        assert_eq(fee, 100 * 3 + 1000 * 5);
    }

    #[test]
    fn the_teardown_limits_are_part_of_the_gas_limits() {
        let fee = max_fee(
            settings(Gas::new(100, 1000), Gas::new(10, 20), GasFees::new(0, 0)),
        );
        assert_eq(fee, 100 * 3 + 1000 * 5);
    }

    #[test(should_fail_with = "sponsored txs carry no priority fee")]
    fn a_da_priority_fee_is_refused() {
        let _ = max_fee(
            settings(Gas::new(100, 1000), Gas::new(0, 0), GasFees::new(1, 0)),
        );
    }

    #[test(should_fail_with = "sponsored txs carry no priority fee")]
    fn an_l2_priority_fee_is_refused() {
        let _ = max_fee(
            settings(Gas::new(100, 1000), Gas::new(0, 0), GasFees::new(0, 1)),
        );
    }

    #[test]
    fn gas_at_the_bound_is_within_it() {
        let bound = TxGas { da_gas: 100, l2_gas: 1000 };
        let no_tip = GasFees::new(0, 0);
        assert(
            gas_within(
                settings(Gas::new(100, 1000), Gas::new(10, 20), no_tip),
                bound,
            ),
        );
        assert(
            !gas_within(
                settings(Gas::new(101, 1000), Gas::new(10, 20), no_tip),
                bound,
            ),
        );
        assert(
            !gas_within(
                settings(Gas::new(100, 1001), Gas::new(10, 20), no_tip),
                bound,
            ),
        );
    }
}
