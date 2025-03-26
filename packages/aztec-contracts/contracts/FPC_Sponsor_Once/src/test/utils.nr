use crate::FPC_Sponsor_Once;
use dep::aztec::{
    oracle::{execution::get_contract_address, random::random},
    prelude::{AztecAddress, NoteHeader},
    protocol_types::storage::map::derive_storage_slot_in_map,
    test::helpers::{cheatcodes, test_environment::TestEnvironment},
};
use dep::std::println;
use std::test::OracleMock;
    use aztec::note::note_viewer_options::NoteViewerOptions;


pub unconstrained fn setupPriv() -> (&mut TestEnvironment, AztecAddress, AztecAddress) {
    let mut env = TestEnvironment::new();
    let person = env.create_account(1);
    let admin = env.create_account(2);
    env.impersonate(admin);

    let initializer = FPC_Sponsor_Once::interface().constructor(admin);
    let fpc_deploy = env.deploy_self("FPC_Sponsor_Once").with_public_void_initializer(initializer);
    let fpc_address = fpc_deploy.to_address();

    (&mut env, person, fpc_address)
}

global input : u128 = u128::from_integer(1);


#[test]
unconstrained fn test_private_entrypoint() {
    let (env, person, fpc_address) = setupPriv();

    env.impersonate(person);

    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_private(input, 0 as Field).call(
        &mut env.private(),
    );

    env.advance_block_by(2);

    let final_counter = FPC_Sponsor_Once::at(fpc_address).get_counter(person).view(&mut env.public());

    assert(final_counter == 1, "Final counter should be 1");
}

#[test]
unconstrained fn test_public_entrypoint() {
    let (env, person, fpc_address) = setupPriv();

    env.impersonate(person);

    let initial_counter = FPC_Sponsor_Once::at(fpc_address).get_counter(person).view(&mut env.public());

    assert(initial_counter == 0, "Initial counter should be 0");


    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_public(input, 0 as Field).call(
        &mut env.private(),
    );

    env.advance_block_by(2);

    let final_counter = FPC_Sponsor_Once::at(fpc_address).get_counter(person).view(&mut env.public());

    assert(final_counter == 1, "Final counter should be 1");

}

#[test(should_fail)]
unconstrained fn test_public_entrypoint_fail() {
    let (env, person, fpc_address) = setupPriv();

    env.impersonate(person);

    let initial_counter = FPC_Sponsor_Once::at(fpc_address).get_counter(person).view(&mut env.public());

    assert(initial_counter == 0, "Initial counter should be 0");


    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_public(input, 0 as Field).call(
        &mut env.private(),
    );

    env.advance_block_by(2);

    let first_counter = FPC_Sponsor_Once::at(fpc_address).get_counter(person).view(&mut env.public());

    assert(first_counter == 1, "First counter should be 1");

    //try to call it again, should fail here
    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_public(input, 0 as Field).call(
        &mut env.private(),
    );
}

#[test(should_fail)]
unconstrained fn test_private_entrypoint_fail() {
    let (env, person, fpc_address) = setupPriv();

    env.impersonate(person);

    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_private(input, 0 as Field).call(
        &mut env.private(),
    );

    env.advance_block_by(2);

    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_private(input, 0 as Field).call(
        &mut env.private(),
    );
}
