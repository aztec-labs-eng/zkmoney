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
use dep::authwit::entrypoint::app::{AppPayload, APP_PAYLOAD_SIZE};
// use crate::authenticator_interface::AuthenticatorInterface;
use dep::authenticators_interface::AuthenticatorInterface;

global INSTALL_KEYS_LEN: u32 = 500;

#[note]
#[derive(Serialize, Deserialize)]
struct AuthenticatorNote {
    address: AztecAddress, // necessary? mb yes if note doesn't tie map key which is az addr
    with_app_payload: bool,
    enabled: bool,
    owner: AztecAddress, // owner to get the secret key to compute the nullifier
}

impl AuthenticatorNote {
    pub fn new(address: AztecAddress, with_app_payload: bool, enabled: bool, owner: AztecAddress) -> Self {
        AuthenticatorNote { address, with_app_payload, enabled, owner, header: NoteHeader::empty() }
    }

    pub fn empty() -> Self {
        AuthenticatorNote {
            address: AztecAddress::zero(),
            with_app_payload: false,
            enabled: false,
            owner: AztecAddress::zero(),
            header: NoteHeader::empty(),
        }
    }

    pub fn validate(self: Self, context: &mut PrivateContext, outer_hash: Field, app_payload: AppPayload) -> bool {
        debug_log("[AuthenticatorNote] validate...");
        debug_log_format("with_app_payload: {}", [self.with_app_payload.to_field()]);
        let mut ret = false;
        // debug_log_format("authenticator: {}", [self.address.to_field()]);
        // debug_log_format("outer_hash: {}", [outer_hash]);
        if self.address != AztecAddress::zero() {
            // debug_log("self.address != AztecAddress::zero()");
            // let call = comptime { FunctionSelector::from_signature("validate(Field, [Field;21])") };
            // ret = context.call_private_function(self.address, call, [outer_hash, app_payload.serialize()]).unpack_into();

            if (self.with_app_payload) {
                ret = AuthenticatorInterface::at(self.address).validate_with_payload(outer_hash, app_payload).call(context);
            } else {
                ret = AuthenticatorInterface::at(self.address).validate(outer_hash).call(context);
            }
        }

        debug_log_format("ret in AuthenticatorNote: {}", [ret.to_field()]);

        ret
    }

    // install
    pub fn install(self: Self, context: &mut PrivateContext, keys: [Field; INSTALL_KEYS_LEN]) {
        AuthenticatorInterface::at(self.address).install(keys).call(context);
    }

    // uninstall
    pub fn uninstall(self: Self, context: &mut PrivateContext) {
        AuthenticatorInterface::at(self.address).uninstall().call(context);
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


pub fn parse_validate_params(hash: Field, app_payload: AppPayload) -> [Field; 1 + APP_PAYLOAD_SIZE] {
    let serialized_app_payload = app_payload.serialize();

    let mut ret: [Field; 1 + APP_PAYLOAD_SIZE] = [0; 1 + APP_PAYLOAD_SIZE];
    ret[0] = hash;
    for i in 0..APP_PAYLOAD_SIZE {
        ret[i + 1] = serialized_app_payload[i];
    }
    ret
}
