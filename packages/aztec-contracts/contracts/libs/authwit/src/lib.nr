use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::FromField},
    oracle::auth_witness::get_auth_witness,
    context::PrivateContext,
};
use dep::constants::{
    MAX_WITNESS_LEN, LAZY_VALIDATION_PUBKEY_INDEX, AUTHMOD_ADDRESS_INDEX, 
    SIGNING_PUBKEYS_INDEX, SIGNING_PUBKEYS_LEN, CLASS_ID_INDEX, PUBKEY_INDEX_INDEX, 
    SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR};
use dep::parser::{verify_computed_address_from_witness, compute_ecdsa_salt};
use dep::aztec::protocol_types::{hash::poseidon2_hash_with_separator, traits::ToField};

pub struct ObsidionAuthWitness {
    pub authmod_address: AztecAddress,
    pub signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN],
    pub class_id: ContractClassId,
    pub pubkey_index: Field,
}

impl ObsidionAuthWitness {
    pub fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {
        let mut signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN] = [0; SIGNING_PUBKEYS_LEN];

        // pubkeys[SIGNING_PUBKEYS_INDEX..SIGNING_PUBKEYS_INDEX + SIGNING_PUBKEYS_LEN]
        for i in 0..SIGNING_PUBKEYS_LEN {
            signing_pubkeys[i] = witness[i + SIGNING_PUBKEYS_INDEX];
        }

        // class_id: witness[CLASS_ID_INDEX]
        let class_id = ContractClassId::from_field(witness[CLASS_ID_INDEX]);

        Self {
            authmod_address: AztecAddress::from_field(witness[AUTHMOD_ADDRESS_INDEX]),
            signing_pubkeys,
            class_id,
            pubkey_index: witness[PUBKEY_INDEX_INDEX],
        }
    }

    pub fn is_valid(self, context: &mut PrivateContext) -> bool {
        assert(self.pubkey_index == LAZY_VALIDATION_PUBKEY_INDEX, "pubkey index is not lazy validation pubkey index");
        let this_address = context.this_address();
        let salt = compute_ecdsa_salt(self.authmod_address, self.signing_pubkeys);
        verify_computed_address_from_witness(this_address, salt, self.class_id)
    }

    pub fn get_signing_pubkey_id(self, account: AztecAddress) -> Field {
       poseidon2_hash_with_separator([self.authmod_address.to_field(), account.to_field(), self.pubkey_index], SIGNING_PUBKEY_ID_DOMAIN_SEPARATOR)
    }
}

pub unconstrained fn get_obsidion_auth_witness(message_hash: Field) -> ObsidionAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    ObsidionAuthWitness::deserialize(witness)
}