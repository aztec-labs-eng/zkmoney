use crate::{config::{CHANGE_DELAY, Config, TipCaps}, RelaySponsor};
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

// `setup` sponsors `SWEEP_SELECTOR` of `SWEEPER`, with `MAX_GAS_LIMIT`, and no function of `ADAPTER`.
pub global SWEEP_SELECTOR: u32 = 0xdeadbeef;
pub global ADAPTER_SELECTOR: u32 = 0xcafe0001;
pub global MAX_GAS_LIMIT: u64 = 300_000;

pub struct Setup {
    pub env: TestEnvironment,
    pub sponsor: AztecAddress,
    pub ledger: AztecAddress,
    pub admin: AztecAddress,
    pub alice: AztecAddress,
    pub bob: AztecAddress,
}

/// A funded sponsor on a ledger. Its gas limit and tip caps are in effect, and nobody is subscribed.
pub unconstrained fn setup() -> Setup {
    let mut env = TestEnvironment::new();
    let admin = env.create_light_account();
    let alice = env.create_light_account();
    let bob = env.create_light_account();

    let ledger = env
        .deploy_opts(
            DeployOptions::new().with_immutables_hash(VAULT),
            "../../../../vendor/aztec-relay/noir-projects/relay_ledger_contract@relay_ledger_contract/RelayLedger",
        )
        .without_initializer();

    let config = Config { ledger, admin, allowance: ALLOWANCE, refill_period: REFILL_PERIOD };
    let sponsor = env.deploy("RelaySponsor").with_public_initializer(
        admin,
        RelaySponsor::interface().constructor(config, tip_caps()),
    );
    env.call_public(
        admin,
        RelaySponsor::at(sponsor).increase_max_gas_limit(
            EthAddress::from_field(SWEEPER),
            SWEEP_SELECTOR,
            MAX_GAS_LIMIT,
        ),
    );

    let message = env.send_l1_to_l2_message(
        credit_content(sponsor, FUNDING),
        0,
        EthAddress::from_field(VAULT),
        ledger,
    );
    env.call_private(alice, RelayLedger::at(ledger).credit(sponsor, FUNDING, message));

    env.mine_block_at(env.last_block_timestamp() + CHANGE_DELAY);
    Setup { env, sponsor, ledger, admin, alice, bob }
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

/// A sweep that is due an hour from now.
pub unconstrained fn sweep_params(setup: Setup, salt: Field) -> RelayParams {
    params_for(
        SWEEPER,
        SWEEP_SELECTOR,
        setup.env.last_block_timestamp() + 3600,
        salt,
    )
}

/// Alice requests the relay of `params`, with no arguments.
pub unconstrained fn relay(setup: Setup, params: RelayParams) -> Field {
    setup.env.call_private(
        setup.alice,
        RelaySponsor::at(setup.sponsor).relay_16_fields(setup.alice, params, [0; 16]),
    )
}

/// The tip caps that the sponsor is deployed with.
pub fn tip_caps() -> TipCaps {
    TipCaps { max_relay_tip: 500_000, max_latency_tip: 1_000_000 }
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
