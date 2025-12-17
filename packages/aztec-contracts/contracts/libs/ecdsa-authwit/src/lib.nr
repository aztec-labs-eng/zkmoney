use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::{FromField, ToField}},
    oracle::auth_witness::get_auth_witness,
};
use dep::constants::{MAX_WITNESS_LEN, SIGNING_PUBKEYS_LEN};
use dep::parser::{parse_field_64_pubkey_to_u8_32, verify_computed_address_from_witness, compute_ecdsa_salt};
use dep::ecdsa_public_key_note::EcdsaPublicKeyNote;
use dep::obsidion_authwit::{ObsidionAuthWitness};

// NOTE: this is in lib as this'll be used for any EcdsaP256Module (for mobile)
pub global SIGNATURE_INDEX: u32 = 67;
pub global SIGNATURE_LEN: u32 = 64;

pub struct EcdsaAuthWitness {
    pub authmod_address: AztecAddress, // 0
    pub signing_pubkeys: [Field; SIGNING_PUBKEYS_LEN], // 1 - 64
    pub class_id: ContractClassId, // 65
    pub pubkey_index: Field, // 66
    pub signature: [u8; SIGNATURE_LEN], // 67 - 130
}

impl EcdsaAuthWitness {
    fn deserialize(witness: [Field; MAX_WITNESS_LEN]) -> Self {

        let obsidion_authwit = ObsidionAuthWitness::deserialize(witness);

        // signature: indices 67-130 (64 bytes)
        let mut signature: [u8; SIGNATURE_LEN] = [0; SIGNATURE_LEN];
        for i in 0..SIGNATURE_LEN {
            signature[i] = witness[i + SIGNATURE_INDEX] as u8;
        }

        Self {
            authmod_address: obsidion_authwit.authmod_address,
            signing_pubkeys: obsidion_authwit.signing_pubkeys,
            class_id: obsidion_authwit.class_id,
            pubkey_index: obsidion_authwit.pubkey_index,
            signature,
        }
    }

    pub fn is_lazy_valid(self, account: AztecAddress) -> bool {
        let salt = compute_ecdsa_salt(self.authmod_address, self.signing_pubkeys);
        verify_computed_address_from_witness(account, salt, self.class_id)
    }

    pub fn to_public_key_note(self, account: AztecAddress) -> EcdsaPublicKeyNote {
        let (pub_key_x, pub_key_y) = parse_field_64_pubkey_to_u8_32(self.signing_pubkeys);
        EcdsaPublicKeyNote::new(pub_key_x, pub_key_y, account)
    }
}

pub unconstrained fn get_ecdsa_auth_witness(message_hash: Field) -> EcdsaAuthWitness {
    let witness: [Field; MAX_WITNESS_LEN] = get_auth_witness(message_hash);
    EcdsaAuthWitness::deserialize(witness)
}
