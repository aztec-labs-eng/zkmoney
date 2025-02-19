use dep::aztec::prelude::{PrivateContext, SharedMutable};
use std::hash::poseidon2;

global SCHEDULED_DELAY_CHANGE: u32 = 3;
global GOOGLE_PUBLIC_KEY_LIMBS_LEN: u32 = 36;
global EMAIL_LEN: u32 = 64;

pub fn bytes_to_fields<let N: u32>(bytes: [u8; N]) -> [Field; N] {
    let mut fields = [0 as Field; N];
    for i in 0..N {
        fields[i] = bytes[i] as Field;
    }
    fields
}

pub fn verifyGooglePublicKey(
    location: SharedMutable<Field, SCHEDULED_DELAY_CHANGE, &mut PrivateContext>,
    public_key_limbs: [Field; 18],
    public_key_redc_limbs: [Field; 18],
) {
    let google_public_key_hash = location.get_current_value();

    let limbs = public_key_limbs.concat(public_key_redc_limbs);
    let hash = poseidon2::Poseidon2::hash(limbs, GOOGLE_PUBLIC_KEY_LIMBS_LEN);

    assert(
        hash == google_public_key_hash,
        f"public key hash mismatch: expected {google_public_key_hash}, got {hash}",
    );
}

pub fn emailHashFromBytes(email_bytes: [u8; EMAIL_LEN]) -> Field {
    let email_bytes_to_field: [Field; EMAIL_LEN] = bytes_to_fields(email_bytes);
    let email_hash = poseidon2::Poseidon2::hash(email_bytes_to_field, EMAIL_LEN);

    email_hash
}

