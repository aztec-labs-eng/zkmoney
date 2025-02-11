//test the email registry, can do it in the end to end tests in TS aswell.

use crate::EmailRegistry;

use dep::aztec::{
    oracle::{execution::get_contract_address, random::random},
    prelude::{AztecAddress, NoteHeader},
    protocol_types::storage::map::derive_storage_slot_in_map,
    test::helpers::{cheatcodes, test_environment::TestEnvironment},
};
    use std::hash::poseidon2;

use dep::std::println;

pub unconstrained fn setup() -> (&mut TestEnvironment, AztecAddress, AztecAddress) {
    let mut env = TestEnvironment::new();

    println("checkpoint 1");

    let admin = env.create_account();
    let user = env.create_account();

    env.impersonate(admin);

    // let initializer = EmailRegistry::interface().constructor(admin);
    // let registry_deploy = env.deploy_self("EmailRegistry").with_private_initializer(initializer);
    // let registry_address = registry_deploy.to_address();

    println("checkpoint 2");

    (&mut env, admin, user)
}

#[test]
unconstrained fn something() {
    let (env, admin, user) = setup();

    let some = poseidon2::Poseidon2::hash([1], 1);
    println(f"some: {some}");

    println("checkpoint 3");
}
