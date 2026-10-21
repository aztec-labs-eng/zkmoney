// TXE tests for DonationRelay: `donate` reaches the token's spend as the instance itself, with no
// authwit, and refuses an empty donation.
use crate::DonationRelay;

use aztec::{
    protocol::address::{AztecAddress, EthAddress},
    test::helpers::test_environment::{CallPrivateOptions, DeployOptions, TestEnvironment},
};
use oxide_token_contract::OxideToken;

unconstrained fn setup() -> (TestEnvironment, AztecAddress, AztecAddress, AztecAddress, AztecAddress) {
    let mut env = TestEnvironment::new();
    let donor = env.create_light_account();
    let pot = env.create_light_account();
    let init = OxideToken::interface().constructor(
        EthAddress::from_field(1),
        "Dai Stablecoin                 ",
        "DAI                            ",
        18,
    );
    let token = env.deploy("@oxide_token_contract/OxideToken").with_public_initializer(donor, init);
    // The donor's wallet makes the instance from a secret it alone holds.
    let relay = env
        .deploy_opts(DeployOptions::new().with_secret(42), "DonationRelay")
        .without_initializer();
    (env, token, relay, donor, pot)
}

// An unfunded instance gets as far as spending its own balance: the transfer's authorization passed.
#[test(should_fail_with = "Balance too low")]
unconstrained fn donate_spends_as_the_instance_without_an_authwit() {
    let (env, token, relay, donor, pot) = setup();
    env.call_private_opts(
        donor,
        CallPrivateOptions::new().with_additional_scopes([relay]),
        DonationRelay::at(relay).donate(token, pot, 5),
    );
}

#[test(should_fail_with = "amount required")]
unconstrained fn donate_refuses_zero() {
    let (env, token, relay, donor, pot) = setup();
    env.call_private(donor, DonationRelay::at(relay).donate(token, pot, 0));
}
