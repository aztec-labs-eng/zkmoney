global PUBLIC_KEY_LIMBS_LEN: u32 = 36;
global EMAIL_LEN: u32 = 64;
global E_LEN: u32 = 1;

pub fn bytes_to_fields<let N: u32>(bytes: [u8; N]) -> [Field; N] {
    let mut fields = [0 as Field; N];
    for i in 0..N {
        fields[i] = bytes[i] as Field;
    }
    fields
}

// This will work the same for Google and Apple,
// Both use the same pub key format
//     RSA 256, e: 65537 (AQAB)
pub fn verify_public_key(
    jwk_id: Field,
    public_key_limbs: [u128; 18],
    public_key_redc_limbs: [u128; 18],
    public_key_e: u128,
) {
    let public_key_limbs = public_key_limbs.concat(public_key_redc_limbs);
    let public_key_limbs_and_e = public_key_limbs.concat([public_key_e]);

    // convert u128 array to field array
    let mut public_key_limbs_and_e_field: [Field; PUBLIC_KEY_LIMBS_LEN + E_LEN] =
        [0; PUBLIC_KEY_LIMBS_LEN + E_LEN];
    for i in 0..public_key_limbs_and_e.len() {
        public_key_limbs_and_e_field[i] = public_key_limbs_and_e[i] as Field;
    }

    let hash = dep::poseidon::poseidon2::Poseidon2::hash(
        public_key_limbs_and_e_field,
        (PUBLIC_KEY_LIMBS_LEN + E_LEN),
    );

    assert(hash == jwk_id, "public key hash does not match the stored hash");
}

pub fn emailHashFromBytes(email_bytes: [u8; EMAIL_LEN]) -> Field {
    let email_bytes_to_field: [Field; EMAIL_LEN] = bytes_to_fields(email_bytes);
    let email_hash = dep::poseidon::poseidon2::Poseidon2::hash(email_bytes_to_field, EMAIL_LEN);

    email_hash
}
