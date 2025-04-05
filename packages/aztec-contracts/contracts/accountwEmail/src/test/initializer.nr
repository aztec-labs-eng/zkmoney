//need to test to make sure we cannot call an initializer twice

use crate::KernelAccountWithEmail;
use dep::uint_note::uint_note::UintNote;
use aztec::{
    oracle::{
        execution::{get_block_number, get_contract_address},
        random::random,
        storage::storage_read,
    },
    prelude::AztecAddress,
    protocol_types::storage::map::derive_storage_slot_in_map,
    test::helpers::{cheatcodes, test_environment::TestEnvironment},
};
use std::test::OracleMock;
use dep::std::println;
use dep::aztec::note::note_viewer_options::NoteViewerOptions;

pub unconstrained fn setup() -> (&mut TestEnvironment, AztecAddress, AztecAddress, AztecAddress) {
  let mut env = TestEnvironment::new();
  let user = env.create_account(1);
  let other_user = env.create_account(2);

  //need to deploy the authenticator contract


  env.impersonate(user);
  let initializer_call_interface = KernelAccountWithEmail::interface().constructor();
  let account_contract = env.deploy_self("KernelAccountWithEmail").with_private_initializer(initializer_call_interface);
  let account_address = account_contract.to_address();

  env.advance_block_by(1);

  (&mut env, user, other_user, account_address)
}

#[test]
unconstrained fn test_initializer() {
  let (mut env, user, other_user, account_address) = setup();

  println("test_initializer");

  env.impersonate(account_address);
  let unconstrained_context = env.unkonstrained();
  let storage = KernelAccountWithEmail::Storage::init(unconstrained_context);
  let initialized = storage.initialized.is_initialized();
  println(f"initialized: {initialized}");

  println("testitng mock initializer");

  env.impersonate(user);
  let mut context = env.private();
  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut context);
}

#[test(should_fail)]
unconstrained fn test_initializer_twice() {
  let (mut env, user, other_user, account_address) = setup();


  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut env.private());

  env.impersonate(account_address);
  let unconstrained_context = env.unkonstrained();
  let storage = KernelAccountWithEmail::Storage::init(unconstrained_context);
  let initialized = storage.initialized.is_initialized();
  println(f"initialized: {initialized}");



  env.advance_block_by(3);
  env.impersonate(user);
  println("should fail here");
  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut env.private());

  //need to get some mock signing keys
}

// #[test]
// unconstrained fn test_initializer_mock_unconstrained() {
//   let (mut env, user, other_user, account_address) = setup();

//   //the purpose of this test is that maybe you can hack the unconstrained check for is initialized to be false 
//   //even when it is true, will this allow you to call the initializer twice?


  
// }


// unconstrained fn get_mock_signing_keys() -> [Field; 500] {
//     let mut keys = [Field::zero(); 500];
    
//     // Set first few values to be non-zero for easy identification
//     keys[0] = Field::from(1);  // x coordinate
//     keys[1] = Field::from(2);  // y coordinate
//     keys[2] = Field::from(3);  // some other metadata
    
//     keys
// }