use dep::aztec::{
    keys::getters::{get_nsk_app, get_public_keys},
    macros::notes::note,
    note::utils::compute_note_hash_for_nullify,
    oracle::debug_log::{debug_log, debug_log_format},
    protocol_types::{
        constants::GENERATOR_INDEX__NOTE_NULLIFIER,
        hash::poseidon2_hash_with_separator,
        traits::{Deserialize, Serialize},
    },
};
use dep::aztec::prelude::{AztecAddress, NoteHeader, NullifiableNote, PrivateContext};
use dep::aztec::protocol_types::abis::function_selector::FunctionSelector;

global INSTALL_KEYS_LEN: u32 = 500;

#[note]
#[derive(Serialize, Deserialize)]
struct AuthenticatorNote {
    address: AztecAddress, // necessary? mb yes if note doesn't tie map key which is az addr
    enabled: bool,
    owner: AztecAddress, // owner to get the secret key to compute the nullifier
}

impl AuthenticatorNote {
    pub fn new(address: AztecAddress, enabled: bool, owner: AztecAddress) -> Self {
        AuthenticatorNote { address, enabled, owner, header: NoteHeader::empty() }
    }

    pub fn empty() -> Self {
        AuthenticatorNote {
            address: AztecAddress::zero(),
            enabled: false,
            owner: AztecAddress::zero(),
            // owner: self.owner,
            header: NoteHeader::empty(),
        }
    }

    pub fn validate(self: Self, context: &mut PrivateContext, outer_hash: Field) -> bool {
        debug_log("[AuthenticatorNote] validate...");

        let mut ret = false;
        // debug_log_format("authenticator: {}", [self.address.to_field()]);
        // debug_log_format("outer_hash: {}", [outer_hash]);
        if self.address != AztecAddress::zero() {
            // debug_log("self.address != AztecAddress::zero()");
            let call = comptime { FunctionSelector::from_signature("validate(Field)") };

            ret = context.call_private_function(self.address, call, [outer_hash]).get_preimage();
        }

        ret
    }

    // install
    pub fn install(self: Self, context: &mut PrivateContext, keys: [Field; INSTALL_KEYS_LEN]) {
        context.call_private_function(
            self.address,
            FunctionSelector::from_signature("install([Field;500])"),
            keys,
        );
    }

    // uninstall
    // pub fn uninstall(self: Self, context: &mut PrivateContext) {
    pub fn uninstall(self: Self, context: &mut PrivateContext, outer_hash: Field) {
        context.call_private_function(
            self.address,
            FunctionSelector::from_signature("uninstall(Field)"),
            [outer_hash],
        );
    }

    // rotate
    pub fn rotate(self: Self, context: &mut PrivateContext, outer_hash: Field) {
        context.call_private_function(
            self.address,
            FunctionSelector::from_signature("rotate(Field)"),
            [outer_hash],
        );
    }
}

impl NullifiableNote for AuthenticatorNote {

    fn compute_nullifier(
        self,
        context: &mut PrivateContext,
        note_hash_for_nullify: Field,
    ) -> Field {
        let owner_npk_m_hash: Field = get_public_keys(self.owner).npk_m.hash();
        let secret = context.request_nsk_app(owner_npk_m_hash);
        poseidon2_hash_with_separator(
            [note_hash_for_nullify, secret],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field,
        )
    }

    unconstrained fn compute_nullifier_without_context(self) -> Field {
        let note_hash_for_nullify = compute_note_hash_for_nullify(self);
        let owner_npk_m_hash: Field = get_public_keys(self.owner).npk_m.hash();
        let secret = get_nsk_app(owner_npk_m_hash);
        poseidon2_hash_with_separator(
            [note_hash_for_nullify, secret],
            GENERATOR_INDEX__NOTE_NULLIFIER as Field,
        )
    }
}
