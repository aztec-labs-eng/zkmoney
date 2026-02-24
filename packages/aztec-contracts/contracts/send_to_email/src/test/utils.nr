use crate::AccountEscrow;
use aztec::{
    protocol::address::AztecAddress,
    test::helpers::test_environment::TestEnvironment,
};


#[test]
pub unconstrained fn deploy_contract(mut env: TestEnvironment, amount: u128, emailhash: Field, token: AztecAddress)
 -> (AztecAddress, AztecAddress) {

  let sender = env.create_light_account();

  std::println(sender);

  // can u deploy without initializer, then call the initializer, to make sure its registered
  env.deploy("AccountEscrow").without_initializer();

  let initializer = AccountEscrow::interface().constructor(amount, emailhash, token);
  dep::std::println(initializer);
  let account_escrow_address = env.deploy("AccountEscrow").with_private_initializer(sender, initializer);
  dep::std::println(account_escrow_address);

  ( account_escrow_address, sender)
}

