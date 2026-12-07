use crate::{config::{Config, MAX_ENTRIES, RelayEntry}, RelaySponsor};
use aztec::{
    protocol::address::{AztecAddress, EthAddress},
    test::helpers::test_environment::{DeployOptions, TestEnvironment},
};
use relay_ledger_contract::{relay::{credit_content, RelayParams}, RelayLedger};

pub global ALLOWANCE: u128 = 5_000_000;
pub global REFILL_PERIOD: u64 = 86400;
pub global FUNDING: u128 = 100_000_000;

pub global VAULT: Field = 0x7000000000000000000000000000000000000001;
pub global SWEEPER: Field = 0x5000000000000000000000000000000000000001;
pub global ADAPTER: Field = 0x5000000000000000000000000000000000000002;

pub global SWEEP_SELECTOR: u32 = 0xdeadbeef;
pub global ADAPTER_SELECTOR: u32 = 0xcafe0001;

// The entries of the config, by index.
pub global SWEEP: u32 = 0;
pub global ADAPTER_CALL: u32 = 1;
pub global EMPTY_ENTRY: u32 = 2;

pub struct Setup {
    pub env: TestEnvironment,
    pub sponsor: AztecAddress,
    pub ledger: AztecAddress,
    pub alice: AztecAddress,
    pub bob: AztecAddress,
}

/// A funded sponsor on a ledger, with nobody subscribed.
pub unconstrained fn setup() -> Setup {
    let mut env = TestEnvironment::new();
    let alice = env.create_light_account();
    let bob = env.create_light_account();

    let ledger = env
        .deploy_opts(
            DeployOptions::new().with_immutables_hash(VAULT),
            "../../../../vendor/aztec-relay/noir-projects/relay_ledger_contract@relay_ledger_contract/RelayLedger",
        )
        .without_initializer();

    let mut entries = [
        RelayEntry {
            target: EthAddress::zero(),
            selector: 0,
            max_gas_limit: 0,
            max_tip_gas: 0,
            max_latency_tip_gas: 0,
        }; MAX_ENTRIES
    ];
    entries[SWEEP] = sweep_entry();
    entries[ADAPTER_CALL] = adapter_entry();
    let config = Config { ledger, entries, allowance: ALLOWANCE, refill_period: REFILL_PERIOD };
    let sponsor = env.deploy("RelaySponsor").with_public_initializer(
        alice,
        RelaySponsor::interface().constructor(config),
    );

    let message = env.send_l1_to_l2_message(
        credit_content(sponsor, FUNDING),
        0,
        EthAddress::from_field(VAULT),
        ledger,
    );
    env.call_private(alice, RelayLedger::at(ledger).credit(sponsor, FUNDING, message));

    Setup { env, sponsor, ledger, alice, bob }
}

/// `sender` subscribes `user`.
pub unconstrained fn subscribe_from(setup: Setup, sender: AztecAddress, user: AztecAddress) {
    setup.env.call_private(sender, RelaySponsor::at(setup.sponsor).subscribe(user));
}

pub unconstrained fn subscribe(setup: Setup, user: AztecAddress) {
    subscribe_from(setup, user, user);
}

pub unconstrained fn is_subscribed(setup: Setup, user: AztecAddress) -> bool {
    setup.env.execute_utility(RelaySponsor::at(setup.sponsor).is_subscribed(user))
}

pub unconstrained fn allowance_of(setup: Setup, user: AztecAddress) -> u128 {
    setup.env.execute_utility(RelaySponsor::at(setup.sponsor).allowance_of(user))
}

pub unconstrained fn ledger_balance(setup: Setup) -> u128 {
    setup.env.view_public(RelayLedger::at(setup.ledger).balance_of(setup.sponsor))
}

/// The sweeper's `sweep`, with no latency tip.
pub fn sweep_entry() -> RelayEntry {
    RelayEntry {
        target: EthAddress::from_field(SWEEPER),
        selector: SWEEP_SELECTOR,
        max_gas_limit: 300_000,
        max_tip_gas: 50_000,
        max_latency_tip_gas: 0,
    }
}

/// A function of the adapter, which may carry a latency tip.
pub fn adapter_entry() -> RelayEntry {
    RelayEntry {
        target: EthAddress::from_field(ADAPTER),
        selector: ADAPTER_SELECTOR,
        max_gas_limit: 300_000,
        max_tip_gas: 50_000,
        max_latency_tip_gas: 100_000,
    }
}

/// A request that costs 2,100,000: 200,000 gas at 10 AZTEC each, and a relay tip of 100,000.
pub fn params_for(target: Field, selector: u32, deadline: u64, salt: Field) -> RelayParams {
    RelayParams {
        target: EthAddress::from_field(target),
        selector,
        args_hash: 1,
        args_len: 0,
        precondition_message: Option::none(),
        precondition_message_tx: Option::none(),
        gas_limit: 200_000,
        max_aztec_per_gas: 10,
        relay_tip: 100_000,
        deadline,
        latency_tip: 0,
        latency_deadline: 0,
        salt,
    }
}

pub global REQUEST_COST: u128 = 2_100_000;
