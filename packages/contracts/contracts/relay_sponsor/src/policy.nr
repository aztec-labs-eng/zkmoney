use crate::config::RelayEntry;
use aztec::protocol::address::AztecAddress;
use relay_ledger_contract::relay::{RelayParams, RelayRequest};

/// Checks a request against `entry` and returns the most that it can cost.
///
/// `RelayExecutor` calls the request's selector on its target, so the two say which L1 function runs.
pub fn approve(params: RelayParams, entry: RelayEntry) -> u128 {
    assert(!entry.target.is_zero(), "entry not configured");
    assert(params.target == entry.target, "target does not match the entry");
    assert(params.selector == entry.selector, "selector does not match the entry");

    assert(params.gas_limit <= entry.max_gas_limit, "gas limit above the entry's");
    // A tip is capped in gas at the request's own price. A higher price raises the cap and the cost alike, so a
    // tip is at most a fixed share of what the request takes from the allowance.
    assert(
        params.relay_tip <= (entry.max_tip_gas as u128) * params.max_aztec_per_gas,
        "relay tip above the entry's",
    );
    assert(
        params.latency_tip <= (entry.max_latency_tip_gas as u128) * params.max_aztec_per_gas,
        "latency tip above the entry's",
    );
    // The vault refunds an unclaimed request only after its latency deadline, and the ledger bounds only `deadline`.
    assert(
        (params.latency_tip == 0) | (params.latency_deadline <= params.deadline),
        "latency deadline after the deadline",
    );

    // The amount the ledger debits for the request.
    RelayRequest {
        app: AztecAddress::zero(),
        target: params.target,
        selector: params.selector,
        args_hash: params.args_hash,
        has_precondition: params.precondition_message.is_some(),
        gas_limit: params.gas_limit,
        max_aztec_per_gas: params.max_aztec_per_gas,
        relay_tip: params.relay_tip,
        deadline: params.deadline,
        latency_tip: params.latency_tip,
        latency_deadline: params.latency_deadline,
        salt: params.salt,
    }
        .max_cost()
}
