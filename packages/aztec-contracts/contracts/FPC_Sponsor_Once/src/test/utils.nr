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
    let person = env.create_account();
    let admin = env.create_account();
    env.impersonate(admin);

    let initializer = FPC_Sponsor_Once::interface().constructor(admin);
    let fpc_deploy = env.deploy_self("FPC_Sponsor_Once").with_public_void_initializer(initializer);
    let fpc_address = fpc_deploy.to_address();

    (&mut env, person, fpc_address)
}

#[test]
unconstrained fn test_stuff() {
    let (env, person, fpc_address) = setupPriv();

    // env.impersonate(fpc_address);

    // let unconstrained_context = env.unkonstrained();
    // let storage = FPC_no_token::Storage::init(unconstrained_context);
    // let counter = storage.counter.at(person.to_field()).view_note().value;

    // println(f"counter: {counter}");

    env.impersonate(person);

    FPC_Sponsor_Once::at(fpc_address).fee_entrypoint_private(1 as U128, person.to_field()).call(
        &mut env.private(),
    );

    env.advance_block_by(2);

    println("here");

    // FPC_no_token::at(fpc_address).fee_entrypoint_private(1, person.to_field()).call(
    //     &mut env.private(),
    // );
}
