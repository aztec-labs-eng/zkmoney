

use dep::aztec::macros::aztec;

//This is for testing purposes only.
//Will sponsor any transaction

// VERSION=0.85.0-alpha-testnet.2 aztec-nargo compile
// rm codegenCache.json && VERSION=0.85.0-alpha-testnet.2 aztec codegen ./ -o ../../src/artifacts

#[aztec]
contract TeeID {
    use dep::aztec::{
        macros::{functions::{initializer, private, public, view}, storage::storage},
        state_vars::{PublicImmutable, PublicMutable},
        protocol_types::{address::AztecAddress},
        protocol_types::traits::{ToField, FromField},
    };

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        teeID: PublicMutable<Field, Context>,
    }

    #[public]
    #[initializer]
    fn constructor(admin: AztecAddress, teeID: Field) {
        storage.admin.initialize(admin);
        storage.teeID.write(teeID);
    }

    #[view]
    #[public]
    fn readTeeID() -> Field {
        let id: Field = storage.teeID.read();
        id
    }

    #[public]
    fn updateTeeID(id: Field) {
        assert(context.msg_sender() == storage.admin.read());

        storage.teeID.write(id);
    }

    
}
