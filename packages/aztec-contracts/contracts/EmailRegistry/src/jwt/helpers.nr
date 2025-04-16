use dep::aztec::prelude::{PrivateContext, SharedMutable};
use dep::aztec::protocol_types::traits::{Deserialize, FromField, Packable, Serialize, ToField};
use std::hash::poseidon2;

global SCHEDULED_DELAY_CHANGE: u32 = 3;
global GOOGLE_PUBLIC_KEY_LIMBS_LEN: u32 = 36;
global EMAIL_LEN: u32 = 64;
global E_LEN: u32 = 1;

pub fn bytes_to_fields<let N: u32>(bytes: [u8; N]) -> [Field; N] {
    let mut fields = [0 as Field; N];
    for i in 0..N {
        fields[i] = bytes[i] as Field;
    }
    fields
}

pub fn verify_public_key(
    location: SharedMutable<bool, SCHEDULED_DELAY_CHANGE, &mut PrivateContext>,
    jwk_id: Field,
    public_key_limbs: [u128; 18],
    public_key_redc_limbs: [u128; 18],
    public_key_e: u128,
) {
    let jwk_id_valid = location.get_current_value();
    assert(jwk_id_valid, "jwt id not found");

    let public_key_limbs = public_key_limbs.concat(public_key_redc_limbs);
    let public_key_limbs_and_e = public_key_limbs.concat([public_key_e]);

    // convert u128 array to field array
    let mut public_key_limbs_and_e_field: [Field; GOOGLE_PUBLIC_KEY_LIMBS_LEN + E_LEN] = [0; GOOGLE_PUBLIC_KEY_LIMBS_LEN + E_LEN];
    for i in 0..public_key_limbs_and_e.len() {
        public_key_limbs_and_e_field[i] = public_key_limbs_and_e[i] as Field;
    }

    let hash = poseidon2::Poseidon2::hash(
        public_key_limbs_and_e_field,
        (GOOGLE_PUBLIC_KEY_LIMBS_LEN + E_LEN),
    );

    assert(hash == jwk_id, "public key hash does not match the stored hash");
}

//this is for contracts that do not have access to the contract storage, and will have to call
//the contract seperately to verify the jwk_id is valid at the point in time.
pub fn verify_external_jwk_id(
    jwk_id: Field,
    public_key_limbs: [u128; 18],
    public_key_redc_limbs: [u128; 18],
    public_key_e: u128,
) {

    let public_key_limbs = public_key_limbs.concat(public_key_redc_limbs);
    let public_key_limbs_and_e = public_key_limbs.concat([public_key_e]);

    let mut public_key_limbs_and_e_field: [Field; GOOGLE_PUBLIC_KEY_LIMBS_LEN + E_LEN] = [0; GOOGLE_PUBLIC_KEY_LIMBS_LEN + E_LEN];
    for i in 0..public_key_limbs_and_e.len() {
        public_key_limbs_and_e_field[i] = public_key_limbs_and_e[i] as Field;
    }

    let hash = poseidon2::Poseidon2::hash(
        public_key_limbs_and_e_field,
        (GOOGLE_PUBLIC_KEY_LIMBS_LEN + E_LEN),
    );

    assert(hash == jwk_id, "public key hash does not match the stored hash");
}

pub fn emailHashFromBytes(email_bytes: [u8; EMAIL_LEN]) -> Field {
    let email_bytes_to_field: [Field; EMAIL_LEN] = bytes_to_fields(email_bytes);
    let email_hash = poseidon2::Poseidon2::hash(email_bytes_to_field, EMAIL_LEN);

    email_hash
}

