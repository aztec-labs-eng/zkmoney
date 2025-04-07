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

//still not ideal to test accounts using the TXE, sad
//will do so using aztecjs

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

  let mut context = env.private();
  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut context);
}

#[test(should_fail)]
unconstrained fn test_initializer_twice() {
  let (mut env, user, other_user, account_address) = setup();

  env.impersonate(account_address);
  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut env.private());

  let unconstrained_context = env.unkonstrained();
  let storage = KernelAccountWithEmail::Storage::init(unconstrained_context);
  let initialized = storage.initialized.is_initialized();
  println(f"initialized: {initialized}");



  env.advance_block_by(3);
  println("should fail here");
  let second_call = KernelAccountWithEmail::at(account_address).init_just_test();
  env.assert_private_call_fails(second_call);

  //need to get some mock signing keys
}

#[test]
unconstrained fn test_initializer_mock_unconstrained() {
  let (mut env, user, other_user, account_address) = setup();

  env.impersonate(account_address);
  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut env.private());

  env.impersonate(user);
  KernelAccountWithEmail::at(account_address).init_just_test().call(&mut env.private());
  //this passes which is not good, another person can call this for someone elses account?
  //maybe this os not a problem when the authenticator is enabled?

  //need to think about it a little more
  
}


// unconstrained fn get_mock_signing_keys() -> [Field; 500] {
//     let mut keys = [Field::zero(); 500];
    
//     // Set first few values to be non-zero for easy identification
//     keys[0] = Field::from(1);  // x coordinate
//     keys[1] = Field::from(2);  // y coordinate
//     keys[2] = Field::from(3);  // some other metadata
    
//     keys
// }