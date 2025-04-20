

use dep::aztec::macros::aztec;

//This is for testing purposes only.
//Will sponsor any transaction

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../src/artifacts

#[aztec]
contract ObsidionSponsor {
    use dep::aztec::{
        macros::{functions::{initializer, private, public}, storage::storage},
        state_vars::{PublicImmutable},
        protocol_types::{address::AztecAddress},
        protocol_types::traits::{ToField, FromField},
    };

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        storage.admin.initialize(admin)
    }

    #[private]
    fn fee_entrypoint_private(max_fee: u128, nonce: Field) {
        context.set_as_fee_payer();
    }

    #[private]
    fn fee_entrypoint_public(max_fee: u128, nonce: Field) {
        context.set_as_fee_payer();
    }

    #[private]
    fn get_accepted_asset() -> AztecAddress {
        storage.admin.read();
    }
}
