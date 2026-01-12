
use dep::aztec::{
    protocol_types::{address::AztecAddress, contract_class_id::ContractClassId, traits::{FromField, ToField}},
    oracle::{
        capsules,
        auth_witness::get_auth_witness,
        debug_log::debug_log_format
    },
};
use aztec::protocol_types::{
    traits::Deserialize,
    hash::poseidon2_hash_with_separator,
};
use dep::parser::{u8_64_to_field_array, u8_256_to_field_array};
use dep::email_registry::jwt::verifyJwt::{JWTInput, JWT_PAYLOAD_JSON_MAX_LEN};
use dep::constants::MAX_WITNESS_LEN;


pub global MPK_JWT_CAPSULE_SLOT: Field = 0x42f0dc5a; // 1123986106 == keccak256("mpkJwtRecoveryCapsuleSlot")[0:4]
pub global MAX_RECOVERY_WITNESS_LEN: u32 = 3;
pub global RECOVERY_MODULE_ADDRESS_INDEX: u32 = 0;
pub global RECOVERY_INDEX_INDEX: u32 = 1;
pub global RECOVERY_PARAM_CAPSULE_SLOT_INDEX: u32 = 2;

pub struct RecoveryParam {
    pub recovery_module_address: AztecAddress,
    pub recovery_index: Field,
    pub recovery_param_capsule_slot: Field,
}

impl RecoveryParam {
    fn deserialize(witness: [Field; MAX_RECOVERY_WITNESS_LEN]) -> Self {
        let address = AztecAddress::from_field(witness[RECOVERY_MODULE_ADDRESS_INDEX]);
        Self {
            recovery_module_address: address,
            recovery_index: witness[RECOVERY_INDEX_INDEX],
            recovery_param_capsule_slot: witness[RECOVERY_PARAM_CAPSULE_SLOT_INDEX],
        }
    }
}

pub unconstrained fn get_recovery_params(message_hash: Field) -> RecoveryParam {
    let witness: [Field; MAX_RECOVERY_WITNESS_LEN] = get_auth_witness(message_hash);
    RecoveryParam::deserialize(witness)
}

////////////////////////////////////////////////////////////////////////////////////////////////////////////////


pub global MAX_MPK_JWT_RECOVERY_PARAMS_LEN: Field = 4;
pub global MPK_WITH_SALT_PREIMAGE_LEN: u32 = 1;
pub global JWK_LEN: u32 = 2235;
pub global MPKJWT_RECOVERY_PARAMS_LEN: u32 = 2;
pub global MPK_HASH_DOMAIN_SEPARATOR: Field = 0xaf305fd9; // 2939183065 == keccak256("mpkHash")[0:4]

pub struct MPKJWTRecoveryParams {
    pub recovery_module_address: AztecAddress,
    pub recovery_index: Field,
    pub mpk_with_salt_preimage: Field,
    pub jwk_param: JWTInput,
}

impl MPKJWTRecoveryParams {
    fn deserialize(message_hash: Field) -> Self {
        let base_params =  unsafe { get_recovery_params(message_hash) };

        // Fetch the mpk_with_salt_preimage capsule
        let mpk_jwt_recovery_params_len_and_slots: [Field; MPKJWT_RECOVERY_PARAMS_LEN] = unsafe { capsules::load(base_params.recovery_module_address, base_params.recovery_param_capsule_slot).unwrap() };
        let mpk_with_salt_preimage_capsule_slot = mpk_jwt_recovery_params_len_and_slots[0];
        let jwk_param_capsule_slot = mpk_jwt_recovery_params_len_and_slots[1];

        let mpk_salt_preimage_capsule: [Field; MPK_WITH_SALT_PREIMAGE_LEN] = unsafe { capsules::load(base_params.recovery_module_address, mpk_with_salt_preimage_capsule_slot).unwrap() };
        let jwk_param_capsule: [Field; JWK_LEN] = unsafe { capsules::load(base_params.recovery_module_address, jwk_param_capsule_slot).unwrap() };

        let deserialized_jwk = JWTInput::deserialize(jwk_param_capsule);

        Self {
            recovery_module_address: base_params.recovery_module_address,
            recovery_index: base_params.recovery_index,
            mpk_with_salt_preimage: mpk_salt_preimage_capsule[0],
            jwk_param: deserialized_jwk,
        }
    }

    pub fn assert_mpk_hash(self, mpk_hash: Field) {
        let hashed_mpk_with_salt_preimage = poseidon2_hash_with_separator([self.mpk_with_salt_preimage], MPK_HASH_DOMAIN_SEPARATOR);
        assert(mpk_hash == hashed_mpk_with_salt_preimage, "invalid mpk hash");
    }
}


pub unconstrained fn get_mpk_jwt_recovery_params(message_hash: Field) -> MPKJWTRecoveryParams {
    MPKJWTRecoveryParams::deserialize(message_hash)
}
