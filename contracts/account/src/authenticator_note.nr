use dep::aztec::prelude::{AztecAddress, NoteHeader, NoteInterface, NullifiableNote, PrivateContext};
use dep::aztec::protocol_types::abis::function_selector::FunctionSelector;
use dep::aztec::{
    note::utils::compute_note_hash_for_nullify,
    keys::getters::get_nsk_app,
    protocol_types::{
        traits::Serialize,
        constants::GENERATOR_INDEX__NOTE_NULLIFIER, 
        hash::poseidon2_hash_with_separator,
    },
    macros::notes::note,
    oracle::debug_log::{debug_log, debug_log_format},
};

global AUTHENTICATOR_NOTE_LEN: u32 = 3;
global INSTALL_KEYS_LEN: u32 = 500;

#[note]
struct AuthenticatorNote {
    address: AztecAddress, // necessary? mb yes if note doesn't tie map key which is az addr
    enabled: bool,
    npk_m_hash: Field // npk_m_hash to get the secret key to compute the nullifier
}

impl AuthenticatorNote {
    pub fn new(
       address: AztecAddress,
       enabled: bool,
       npk_m_hash: Field, 
    ) -> Self {
        AuthenticatorNote { 
            address, 
            enabled, 
            npk_m_hash,
            header: NoteHeader::empty()
        }
    }

    pub fn empty() -> Self {
        AuthenticatorNote { 
            address: AztecAddress::zero(), 
            enabled: false, 
            npk_m_hash: 0,
            header: NoteHeader::empty()
        }
    }

    pub fn validate(
        self: Self,
        context: &mut PrivateContext,
        outer_hash: Field
    ) -> bool {
         debug_log("[AuthenticatorNote] validate...");

        let mut ret = false;
        // debug_log_format("authenticator: {}", [self.address.to_field()]);
        // debug_log_format("outer_hash: {}", [outer_hash]);
        if self.address != AztecAddress::zero() {
            // debug_log("self.address != AztecAddress::zero()");
            let call = comptime {
               FunctionSelector::from_signature("validate(Field)")
            };

            ret = context.call_private_function(
               self.address,
               call,
               [outer_hash],
            ).unpack_into();
        } 

        // debug_log_format("ret: {}", [ret.to_field()]);

        ret 
    }

    // install
    pub fn install(
        self: Self,
        context: &mut PrivateContext,
        keys: [Field; INSTALL_KEYS_LEN]
    ) {
        context.call_private_function(
            self.address,
            FunctionSelector::from_signature("install([Field;500])"),
            keys
        );
    }

    // uninstall
    pub fn uninstall(
        self: Self,
        context: &mut PrivateContext
    ) {
        context.call_private_function(
            self.address,
            FunctionSelector::from_signature("uninstall()"),
            [],
        );
    }
}

impl NullifiableNote for AuthenticatorNote {

    fn compute_nullifier(self, context: &mut PrivateContext, note_hash_for_nullify: Field) -> Field {
        let secret = context.request_nsk_app(self.npk_m_hash);
        poseidon2_hash_with_separator(
            [
            note_hash_for_nullify,
            secret
        ],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field
        )
    }

    unconstrained fn compute_nullifier_without_context(self) -> Field {
        let note_hash_for_nullify = compute_note_hash_for_nullify(self);
        let secret = get_nsk_app(self.npk_m_hash);
        poseidon2_hash_with_separator(
            [
            note_hash_for_nullify,
            secret
        ],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field
        )
    }
}