use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::FromField},
    oracle::auth_witness::get_auth_witness,
    context::PrivateContext,
};
use dep::constants::MAX_WITNESS_LEN;
use dep::parser::{verify_computed_address_from_witness, compute_ecdsa_salt};
use dep::aztec::protocol_types::{hash::poseidon2_hash_with_separator, traits::ToField};
use crate::DOMAIN_SEPARATOR;

pub global LAZY_VALIDATION_PUBKEY_INDEX: Field = 0;
pub global AUTHMOD_ADDRESS_INDEX: u32 = 0;
pub global SIGNING_PUBKEYS_INDEX: u32 = 1;
pub global SIGNING_PUBKEYS_LEN: u32 = 64;
pub global CLASS_ID_INDEX: u32 = 65;
pub global PUBKEY_INDEX_INDEX: u32 = 66;

// LazyValidationWitness is helper for lazy validation which is a type of validation scheme that  doesn't rely on any states.
// Instead, it verifies pubkeys and authmod that are used to derive salt against the computed address.
pub struct LazyValidationWitness {
    pub authmod_address: AztecAddress,
    pub signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN],
    pub class_id: ContractClassId,
    pub pubkey_index: Field,
}

impl LazyValidationWitness {
    pub fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let mut signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN] = [0; SIGNING_PUBKEYS_LEN];

        // pubkeys[SIGNING_PUBKEYS_INDEX..SIGNING_PUBKEYS_INDEX + SIGNING_PUBKEYS_LEN]
        for i in 0..SIGNING_PUBKEYS_LEN {
            signing_pubkeys[i] = witness[i + SIGNING_PUBKEYS_INDEX];
        }

        // class_id: witness[CLASS_ID_INDEX]
        let class_id = ContractClassId::from_field(witness[CLASS_ID_INDEX]);

        assert(witness[PUBKEY_INDEX_INDEX] == LAZY_VALIDATION_PUBKEY_INDEX, "invalid pubkey index");

        Self {
            authmod_address: AztecAddress::from_field(witness[AUTHMOD_ADDRESS_INDEX]),
            signing_pubkeys,
            class_id,
            pubkey_index: witness[PUBKEY_INDEX_INDEX],
        }
    }

    pub fn is_valid(self, context: &mut PrivateContext) -> bool {
        let this_address = context.this_address();
        let salt = compute_ecdsa_salt(self.authmod_address, self.signing_pubkeys);
        verify_computed_address_from_witness(this_address, salt, self.class_id)
    }

    pub fn get_signing_pubkey_id(self, account: AztecAddress) -> Field {
       poseidon2_hash_with_separator([self.authmod_address.to_field(), account.to_field(), LAZY_VALIDATION_PUBKEY_INDEX], DOMAIN_SEPARATOR)
    }
}

pub unconstrained fn get_lazy_validation_witness(message_hash: Field) -> LazyValidationWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    LazyValidationWitness::deserialize(witness)
}
