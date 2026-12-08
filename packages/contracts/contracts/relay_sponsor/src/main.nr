pub mod allowance;
pub mod config;
mod test;

use aztec::macros::aztec;

/// Pays for its users' L1 relays. It is the `app` of a `RelayLedger`: the ledger debits its balance for each request,
/// and relayers are paid from the AZTEC that was deposited for it in the L1 vault.
///
/// A user subscribes once and gets an allowance of AZTEC, a private note that becomes full again each
/// `refill_period`. Each request takes its maximum cost from the allowance. What the request does not use goes back
/// to this contract's balance, not to the allowance.
///
/// Anyone can subscribe, with as many addresses as they make. So the allowance bounds what one address spends, and
/// only the contract's balance on the ledger bounds what the contract pays in all.
///
/// The contract forwards a request to the ledger only if the admin sponsors its L1 function: the function has a gas
/// limit in `max_gas_limits`. The contract checks nothing else of the call. The admin also sets the most that a
/// request can tip its relayer (`TipCaps`).
///
/// The admin can only increase a gas limit or a tip cap, and an increase takes effect an hour later. So the admin
/// cannot stop the contract from paying for a function.
///
/// Only a user's keys can nullify their allowance note, so no function looks at the caller. A call works from the
/// user's account and from a fee-paying contract that dispatches it.
///
/// Nothing can change the config, decrease a gas limit or a tip cap, or withdraw the balance. Fund the contract in
/// small amounts.
#[aztec]
pub contract RelaySponsor {
    use crate::{
        allowance::{AllowanceNote, refresh_allowance_note, spendable_at},
        config::{CHANGE_DELAY, Config, TipCaps},
    };
    use aztec::{
        macros::{functions::{external, initializer, internal}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::address::{AztecAddress, EthAddress},
        state_vars::{DelayedPublicMutable, Map, Owned, PrivateMutable, PublicImmutable},
    };
    use fpc_lib::bounded_anchor_timestamp;
    use relay_ledger_contract::{relay::{RelayParams, RelayRequest}, RelayLedger};

    #[storage]
    struct Storage<Context> {
        config: PublicImmutable<Config, Context>,
        // The most gas that a request for an L1 function can ask for.
        // L1 contract address -> function selector -> max gas limit
        max_gas_limits: Map<EthAddress, Map<u32, DelayedPublicMutable<u64, CHANGE_DELAY, Context>, Context>, Context>,
        tip_caps: DelayedPublicMutable<TipCaps, CHANGE_DELAY, Context>,
        allowances: Owned<PrivateMutable<AllowanceNote, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(config: Config, tip_caps: TipCaps) {
        self.storage.config.initialize(config);
        self.storage.tip_caps.schedule_value_change(tip_caps);
    }

    /// Increases the tip caps. Neither cap can go down. The new caps take effect `CHANGE_DELAY` later.
    #[external("public")]
    fn increase_tip_caps(tip_caps: TipCaps) {
        assert(self.msg_sender() == self.storage.config.read().admin, "caller is not the admin");
        // The caps that were set last, in effect or not. So a smaller increase cannot replace a pending one.
        let (last, _) = self.storage.tip_caps.get_scheduled_value();
        assert(
            (tip_caps.max_relay_tip >= last.max_relay_tip)
                & (tip_caps.max_latency_tip >= last.max_latency_tip),
            "tip caps can only increase",
        );
        self.storage.tip_caps.schedule_value_change(tip_caps);
    }

    /// Increases the most gas that a request for the function `selector` of `target` can ask for. The first call
    /// for a function makes the contract pay for it, and no call stops that. The limit takes effect `CHANGE_DELAY`
    /// later.
    ///
    /// The target and selector are all that the contract checks of a call. So sponsor only a function that is safe
    /// to call with any arguments: one that checks its own.
    #[external("public")]
    fn increase_max_gas_limit(target: EthAddress, selector: u32, max_gas_limit: u64) {
        assert(self.msg_sender() == self.storage.config.read().admin, "caller is not the admin");
        let limit = self.storage.max_gas_limits.at(target).at(selector);
        // The limit that was set last, in effect or not. So a smaller increase cannot replace a pending one.
        let (last, _) = limit.get_scheduled_value();
        assert(max_gas_limit > last, "gas limit can only increase");
        limit.schedule_value_change(max_gas_limit);
    }

    /// Gives `user` a full allowance. It works once per address, and only with the keys of `user`.
    ///
    /// TODO: This is currently fully ungated as this is just a PoC and it's likely this will merge in with ClaimFPC
    /// for efficiency reasons.
    #[external("private")]
    fn subscribe(user: AztecAddress) {
        let config = self.storage.config.read();
        // The first period starts at a bounded anchor. An older one would let the first refill come early.
        let refilled_at = bounded_anchor_timestamp(self.context);
        self
            .storage
            .allowances
            .at(user)
            .initialize(AllowanceNote { available: config.allowance, refilled_at })
            .deliver(MessageDelivery::onchain_unconstrained());
    }

    // Each function below requests the relay of an L1 call from the ledger, pays for it from `user`'s allowance and
    // returns the request id. There is one function per size of `args` of the ledger, and a request uses the
    // smallest that holds its arguments. `params` and `args` are the ledger's, and `args` passes through unread.

    #[external("private")]
    fn relay_16_fields(user: AztecAddress, params: RelayParams, args: [Field; 16]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_16_fields(params, args))
    }

    #[external("private")]
    fn relay_32_fields(user: AztecAddress, params: RelayParams, args: [Field; 32]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_32_fields(params, args))
    }

    #[external("private")]
    fn relay_64_fields(user: AztecAddress, params: RelayParams, args: [Field; 64]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_64_fields(params, args))
    }

    #[external("private")]
    fn relay_128_fields(user: AztecAddress, params: RelayParams, args: [Field; 128]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_128_fields(params, args))
    }

    #[external("private")]
    fn relay_256_fields(user: AztecAddress, params: RelayParams, args: [Field; 256]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_256_fields(params, args))
    }

    #[external("private")]
    fn relay_512_fields(user: AztecAddress, params: RelayParams, args: [Field; 512]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_512_fields(params, args))
    }

    #[external("private")]
    fn relay_1024_fields(user: AztecAddress, params: RelayParams, args: [Field; 1024]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_1024_fields(params, args))
    }

    #[external("private")]
    fn relay_2048_fields(user: AztecAddress, params: RelayParams, args: [Field; 2048]) -> Field {
        let ledger = self.internal._consume_allowance(user, params);
        self.call(RelayLedger::at(ledger).request_relay_2048_fields(params, args))
    }

    /// Checks the request against the gas limit of its L1 function and the tip caps, and takes its maximum cost
    /// from `user`'s allowance. Returns the ledger to send the request to.
    ///
    /// Only the keys of `user` can nullify the note, and that is what authorizes the request.
    #[internal("private")]
    fn _consume_allowance(user: AztecAddress, params: RelayParams) -> AztecAddress {
        let config = self.storage.config.read();
        let max_gas_limit =
            self.storage.max_gas_limits.at(params.target).at(params.selector).get_current_value();
        let tip_caps = self.storage.tip_caps.get_current_value();

        assert(max_gas_limit != 0, "call is not sponsored");
        assert(params.gas_limit <= max_gas_limit, "gas limit above the cap");
        // The relayer gets a tip in full, on top of the gas that it spent. A user who relays their own request
        // keeps it, so the caps are what a user can take out of an allowance per request.
        assert(params.relay_tip <= tip_caps.max_relay_tip, "relay tip above the cap");
        assert(params.latency_tip <= tip_caps.max_latency_tip, "latency tip above the cap");
        // The vault refunds an unclaimed request only after its latency deadline, and the ledger bounds only
        // `deadline`.
        assert(
            (params.latency_tip == 0) | (params.latency_deadline <= params.deadline),
            "latency deadline after the deadline",
        );

        // The request that the ledger builds. Its maximum cost is what the ledger debits.
        let max_cost = RelayRequest {
            app: self.address,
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
            .max_cost();

        let anchor_ts = bounded_anchor_timestamp(self.context);
        self
            .storage
            .allowances
            .at(user)
            .replace(|note| {
                refresh_allowance_note(
                    note,
                    max_cost,
                    anchor_ts,
                    config.allowance,
                    config.refill_period,
                )
            })
            .deliver(MessageDelivery::onchain_unconstrained());
        config.ledger
    }

    /// Whether `user` holds an allowance. A wallet picks between `subscribe` and a relay by this: `allowance_of` is
    /// zero both for a user who did not subscribe and for one who spent everything.
    #[external("utility")]
    unconstrained fn is_subscribed(user: AztecAddress) -> pub bool {
        self.storage.allowances.at(user).is_initialized()
    }

    /// The most AZTEC that a request of `user` can cost now.
    #[external("utility")]
    unconstrained fn allowance_of(user: AztecAddress) -> pub u128 {
        let allowance = self.storage.allowances.at(user);
        if allowance.is_initialized() {
            let config = self.storage.config.read();
            spendable_at(
                allowance.view_note(),
                self.context.timestamp(),
                config.allowance,
                config.refill_period,
            )
        } else {
            0
        }
    }

    /// The gas limit in effect now for the function `selector` of `target`. Zero: the contract does not pay for it.
    #[external("utility")]
    unconstrained fn get_max_gas_limit(target: EthAddress, selector: u32) -> pub u64 {
        self.storage.max_gas_limits.at(target).at(selector).get_current_value()
    }

    /// The tip caps in effect now.
    #[external("utility")]
    unconstrained fn get_tip_caps() -> pub TipCaps {
        self.storage.tip_caps.get_current_value()
    }

    #[external("utility")]
    unconstrained fn get_config() -> pub Config {
        self.storage.config.read()
    }
}
