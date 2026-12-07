pub mod allowance;
pub mod config;
pub mod policy;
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
/// The contract forwards a request to the ledger only if the config lists its L1 function (`RelayEntry` in
/// config.nr). It checks nothing else of the call.
///
/// Only a user's keys can nullify their allowance note, so no function looks at the caller. A call works from the
/// user's account and from a fee-paying contract that dispatches it.
///
/// Nothing can change the config and nothing can withdraw the balance. Fund the contract in small amounts.
#[aztec]
pub contract RelaySponsor {
    use crate::{
        allowance::{AllowanceNote, refresh_allowance_note, spendable_at},
        config::Config,
        policy::approve,
    };
    use aztec::{
        macros::{functions::{external, initializer, internal}, storage::storage},
        messages::delivery::MessageDelivery,
        protocol::address::AztecAddress,
        state_vars::{Owned, PrivateMutable, PublicImmutable},
    };
    use fpc_lib::bounded_anchor_timestamp;
    use relay_ledger_contract::{relay::RelayParams, RelayLedger};

    #[storage]
    struct Storage<Context> {
        config: PublicImmutable<Config, Context>,
        allowances: Owned<PrivateMutable<AllowanceNote, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(config: Config) {
        self.storage.config.initialize(config);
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
    // smallest that holds its arguments. `params` and `args` are the ledger's, and `args` passes through
    // unread. `entry_index` names the entry of the config that lists the call.

    #[external("private")]
    fn relay_16_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 16],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_16_fields(params, args))
    }

    #[external("private")]
    fn relay_32_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 32],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_32_fields(params, args))
    }

    #[external("private")]
    fn relay_64_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 64],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_64_fields(params, args))
    }

    #[external("private")]
    fn relay_128_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 128],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_128_fields(params, args))
    }

    #[external("private")]
    fn relay_256_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 256],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_256_fields(params, args))
    }

    #[external("private")]
    fn relay_512_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 512],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_512_fields(params, args))
    }

    #[external("private")]
    fn relay_1024_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 1024],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_1024_fields(params, args))
    }

    #[external("private")]
    fn relay_2048_fields(
        user: AztecAddress,
        params: RelayParams,
        args: [Field; 2048],
        entry_index: u32,
    ) -> Field {
        let ledger = self.internal._pay(user, params, entry_index);
        self.call(RelayLedger::at(ledger).request_relay_2048_fields(params, args))
    }

    /// Checks the request against the config's entry at `entry_index`, takes its cost from `user`'s allowance, and
    /// returns the ledger. Only the keys of `user` can nullify the note, and that is what authorizes the spend.
    #[internal("private")]
    fn _pay(user: AztecAddress, params: RelayParams, entry_index: u32) -> AztecAddress {
        let config = self.storage.config.read();
        let cost = approve(params, config.entries[entry_index]);

        let anchor_ts = bounded_anchor_timestamp(self.context);
        self
            .storage
            .allowances
            .at(user)
            .replace(|note| {
                refresh_allowance_note(
                    note,
                    cost,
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

    #[external("utility")]
    unconstrained fn get_config() -> pub Config {
        self.storage.config.read()
    }
}
