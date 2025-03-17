use crate::IdentityRegistry;
use dep::aztec::{
    oracle::{execution::get_contract_address, random::random},
    prelude::{AztecAddress, NoteHeader},
    protocol_types::storage::map::derive_storage_slot_in_map,
    test::helpers::{cheatcodes, test_environment::TestEnvironment},
};
use dep::std::println;
use std::test::OracleMock;
    use aztec::note::note_viewer_options::NoteViewerOptions;

global ZERO_ADDRESS: AztecAddress = AztecAddress::from_field(
        0x0000000000000000000000000000000000000000000000000000000000000000,
    );

pub unconstrained fn setupPub() -> (&mut TestEnvironment, AztecAddress, AztecAddress, AztecAddress) {
    let mut env = TestEnvironment::new();
    // Create accounts with a single numeric seed
    let person = env.create_account(1);
    let admin = env.create_account(2);
    env.impersonate(admin);

    println("check 1");

    let initializer = IdentityRegistry::interface().constructor(admin);
    let identity_registry = env.deploy_self("IdentityRegistry").with_public_void_initializer(initializer);
    let ir_address = identity_registry.to_address();

    println("check 2");

    (&mut env, admin, person, ir_address)
}

#[test]
unconstrained fn deploy_contract() {
    let (env, admin, person, ir_address) = setupPub();
    println("check 3");

    println(f"ir_address: {ir_address}");
    assert(ir_address != ZERO_ADDRESS);
}

