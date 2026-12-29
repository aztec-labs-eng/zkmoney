use crate::config::Rail;
use aztec::protocol::address::AztecAddress;
use relay_ledger_contract::relay::{RelayParams, RelayRequest};

/// The most AZTEC the ledger debits `app` for the request of `params`, once the rail relays its L1 function and its
/// price, tips and deadline are within the rail's caps. The allowance bounds the gas limit.
pub fn relay_max_cost(app: AztecAddress, rail: Rail, params: RelayParams, anchor_ts: u64) -> u128 {
    assert(
        rail.relays_any_call()
            | ((params.target == rail.relay_target) & (params.selector == rail.relay_selector)),
        "rail does not relay this call",
    );
    assert(params.max_aztec_per_gas <= rail.max_aztec_per_gas, "gas price above the cap");
    assert(
        params.max_priority_aztec_per_gas <= rail.max_priority_aztec_per_gas,
        "priority gas price above the cap",
    );
    assert(params.relay_tip <= rail.max_relay_tip, "relay tip above the cap");
    assert(params.latency_tip <= rail.max_latency_tip, "latency tip above the cap");
    assert(params.deadline <= anchor_ts + rail.max_relay_lifetime, "relay deadline above the cap");
    // The vault refunds an unclaimed request only after its latency deadline, and the ledger bounds only `deadline`.
    assert(
        (params.latency_tip == 0) | (params.latency_deadline <= params.deadline),
        "latency deadline after the deadline",
    );

    // The request that the ledger builds from `params`.
    RelayRequest {
        app,
        target: params.target,
        selector: params.selector,
        args_hash: params.args_hash,
        args_len: params.args_len,
        has_precondition: params.precondition_message.is_some(),
        gas_limit: params.gas_limit,
        max_aztec_per_gas: params.max_aztec_per_gas,
        max_priority_aztec_per_gas: params.max_priority_aztec_per_gas,
        relay_tip: params.relay_tip,
        deadline: params.deadline,
        latency_tip: params.latency_tip,
        latency_deadline: params.latency_deadline,
        salt: params.salt,
    }
        .max_cost()
}

mod test {
    use crate::config::Rail;
    use super::relay_max_cost;
    use aztec::protocol::{address::{AztecAddress, EthAddress}, traits::FromField};
    use relay_ledger_contract::relay::RelayParams;

    global APP: AztecAddress = AztecAddress::from_field(0xfec);
    global TARGET: Field = 0x5000000000000000000000000000000000000001;
    global SELECTOR: u32 = 0xdeadbeef;
    global ANCHOR: u64 = 1_800_000_000;
    global LIFETIME: u64 = 3600;
    global DEADLINE: u64 = ANCHOR + LIFETIME;

    /// A rail that relays one L1 function.
    fn rail() -> Rail {
        Rail {
            gate_selector: 0xa1,
            relay_target: EthAddress::from_field(TARGET),
            relay_selector: SELECTOR,
            allowance: 0,
            refill_period: 0,
            max_aztec_per_gas: 10,
            max_priority_aztec_per_gas: 3,
            max_relay_tip: 500_000,
            max_latency_tip: 1_000_000,
            max_relay_lifetime: LIFETIME,
            min_relay_balance: 0,
            max_l2_fee: 0,
        }
    }

    /// A request at every cap, with no latency tip. It costs (74,000 + 300,000 + 5,300) * 10 + 500,000.
    fn params() -> RelayParams {
        RelayParams {
            target: EthAddress::from_field(TARGET),
            selector: SELECTOR,
            args_hash: 1,
            args_len: 0,
            precondition_message: Option::none(),
            precondition_message_tx: Option::none(),
            gas_limit: 300_000,
            max_aztec_per_gas: 10,
            max_priority_aztec_per_gas: 3,
            relay_tip: 500_000,
            deadline: DEADLINE,
            latency_tip: 0,
            latency_deadline: 0,
            salt: 7,
        }
    }

    global COST_AT_THE_CAPS: u128 = 4_293_000;

    fn max_cost(rail: Rail, params: RelayParams) -> u128 {
        relay_max_cost(APP, rail, params, ANCHOR)
    }

    #[test]
    fn a_request_at_every_cap_costs_its_gas_and_tip() {
        assert_eq(max_cost(rail(), params()), COST_AT_THE_CAPS);
    }

    #[test]
    fn a_higher_gas_limit_costs_more() {
        let mut larger = params();
        larger.gas_limit = 5_000_000;
        assert_eq(max_cost(rail(), larger), COST_AT_THE_CAPS + 4_700_000 * 10);
    }

    #[test]
    fn a_precondition_adds_its_overhead() {
        let mut with_precondition = params();
        with_precondition.precondition_message = Option::some(42);
        assert_eq(max_cost(rail(), with_precondition), COST_AT_THE_CAPS + 12_700 * 10);
    }

    #[test]
    fn args_add_their_gas() {
        let mut with_args = params();
        with_args.args_len = 1000;
        assert_eq(max_cost(rail(), with_args), COST_AT_THE_CAPS + 1000 * 17 * 10);
    }

    #[test]
    fn a_latency_tip_is_part_of_the_cost() {
        let mut tipped = params();
        tipped.latency_tip = 1_000_000;
        tipped.latency_deadline = DEADLINE;
        assert_eq(max_cost(rail(), tipped), COST_AT_THE_CAPS + 1_000_000);
    }

    #[test(should_fail_with = "gas price above the cap")]
    fn fails_on_a_gas_price_above_the_cap() {
        let mut over = params();
        over.max_aztec_per_gas = 11;
        let _ = max_cost(rail(), over);
    }

    #[test(should_fail_with = "priority gas price above the cap")]
    fn fails_on_a_priority_gas_price_above_the_cap() {
        let mut over = params();
        over.max_priority_aztec_per_gas = 4;
        let _ = max_cost(rail(), over);
    }

    #[test(should_fail_with = "relay tip above the cap")]
    fn fails_on_a_relay_tip_above_the_cap() {
        let mut over = params();
        over.relay_tip = 500_001;
        let _ = max_cost(rail(), over);
    }

    #[test(should_fail_with = "latency tip above the cap")]
    fn fails_on_a_latency_tip_above_the_cap() {
        let mut over = params();
        over.latency_tip = 1_000_001;
        over.latency_deadline = DEADLINE;
        let _ = max_cost(rail(), over);
    }

    #[test(should_fail_with = "relay deadline above the cap")]
    fn fails_on_a_deadline_past_the_rails_lifetime() {
        let mut late = params();
        late.deadline = DEADLINE + 1;
        let _ = max_cost(rail(), late);
    }

    #[test(should_fail_with = "latency deadline after the deadline")]
    fn fails_on_a_latency_deadline_after_the_deadline() {
        let mut late = params();
        late.latency_tip = 1;
        late.latency_deadline = DEADLINE + 1;
        let _ = max_cost(rail(), late);
    }

    #[test]
    fn a_latency_deadline_without_a_tip_is_not_checked() {
        // The vault ignores it, so it cannot delay a refund.
        let mut untipped = params();
        untipped.latency_deadline = DEADLINE + 1;
        assert_eq(max_cost(rail(), untipped), COST_AT_THE_CAPS);
    }

    #[test(should_fail_with = "rail does not relay this call")]
    fn fails_on_another_function_of_the_rails_target() {
        let mut other = params();
        other.selector = 0xcafe0001;
        let _ = max_cost(rail(), other);
    }

    #[test(should_fail_with = "rail does not relay this call")]
    fn fails_on_the_rails_selector_at_another_target() {
        let mut other = params();
        other.target = EthAddress::from_field(TARGET + 1);
        let _ = max_cost(rail(), other);
    }

    #[test]
    fn a_rail_without_a_target_relays_any_call() {
        let mut open = rail();
        open.relay_target = EthAddress::zero();
        open.relay_selector = 0;
        assert_eq(max_cost(open, params()), COST_AT_THE_CAPS);
    }
}
