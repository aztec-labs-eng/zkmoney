use aztec::macros::aztec;

#[aztec]
pub contract PasswordFPC {
    use aztec::{
        macros::{
            functions::{allow_phase_change, external, initializer, only_self, view},
            notes::note,
            storage::storage,
        },
        protocol::{address::AztecAddress, hash::poseidon2_hash, traits::Serialize},
        state_vars::PublicImmutable,
    };
    use compressed_string::FieldCompressedString;

    // #[derive(Eq, Serialize, Packable, Deserialize)]
    // #[note]
    // struct PasswordHashNote {
    //     hash: Field,
    // }

    #[storage]
    struct Storage<Context> {
        admin: PublicImmutable<AztecAddress, Context>,
        password: PublicImmutable<Field, Context>,
    }

    ///////////////////////////////////////
    ///////  Account Contract Logic  //////
    ///////////////////////////////////////

    // Constructs the contract
    #[external("private")]
    #[initializer]
    fn constructor(password: str<31>) {
        let admin = self.msg_sender();
        let password_hash = get_password_hash(password);
        self.enqueue(PasswordFPC::at(self.address)._set_storage(admin, password_hash))
    }

    #[external("public")]
    #[only_self]
    fn _set_storage(admin: AztecAddress, password_hash: Field) {
        self.storage.admin.initialize(admin);
        self.storage.password.initialize(password_hash)
    }

    ///////////////////////////////////////
    ///////  FPC Contract Logic  //////
    ///////////////////////////////////////

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_private(max_fee: u128, nonce: Field, password: str<31>) {
        let password_hash = get_password_hash(password);
        assert(password_hash == self.storage.password.read(), "invalid password");
        self.context.set_as_fee_payer();
        self.context.end_setup();
    }

    #[external("private")]
    #[allow_phase_change]
    fn fee_entrypoint_public(max_fee: u128, nonce: Field, password: str<31>) {
        let password_hash = get_password_hash(password);
        assert(password_hash == self.storage.password.read(), "invalid password");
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
