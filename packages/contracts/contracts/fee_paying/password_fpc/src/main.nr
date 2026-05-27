use aztec::macros::aztec;

#[aztec]
pub contract PasswordFPC {
    use address_note::AddressNote;
    use aztec::{
        macros::{
            functions::{allow_phase_change, external, initializer, view},
            notes::note,
            storage::storage,
        },
        messages::message_delivery::MessageDelivery,
        protocol::{
            address::AztecAddress,
            hash::poseidon2_hash,
            traits::{Deserialize, Packable, Serialize},
        },
        state_vars::SinglePrivateImmutable,
    };
    use compressed_string::FieldCompressedString;

    #[derive(Eq, Serialize, Packable, Deserialize)]
    #[note]
    struct PasswordHashNote {
        hash: Field,
    }

    #[storage]
    struct Storage<Context> {
        admin: SinglePrivateImmutable<AddressNote, Context>,
        password: SinglePrivateImmutable<PasswordHashNote, Context>,
    }

    ///////////////////////////////////////
    ///////  Account Contract Logic  //////
    ///////////////////////////////////////

    // Constructs the contract
    #[external("private")]
    #[initializer]
    fn constructor(password: str<31>) {
        let admin = self.msg_sender();
        self.storage.admin.initialize(AddressNote { address: admin }).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
        let password_hash = get_password_hash(password);
        self.storage.password.initialize(PasswordHashNote { hash: password_hash }).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
    }

    ///////////////////////////////////////
    ///////  FPC Contract Logic  //////
    ///////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_private(max_fee: u128, nonce: Field, password: str<31>) {
        let password_hash = get_password_hash(password);
        assert(password_hash == self.storage.password.get_note().hash, "invalid password");
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_public(max_fee: u128, nonce: Field, password: str<31>) {
        let password_hash = get_password_hash(password);
        assert(password_hash == self.storage.password.get_note().hash, "invalid password");
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    #[external("private")]
    #[view]
    fn get_accepted_asset() -> AztecAddress {
        self.context.this_address()
    }

    #[contract_library_method]
    fn get_password_hash(password: str<31>) -> Field {
        let field_compressed_str = FieldCompressedString::from_string(password);
        poseidon2_hash(field_compressed_str.serialize())
    }
}
