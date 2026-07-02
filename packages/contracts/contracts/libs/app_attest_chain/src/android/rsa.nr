/// RSA PKCS#1 v1.5 / SHA-256 signature verification (RSA-2048 and RSA-4096).
/// Adapted from zkpassport/circuits sig-check/rsa. Uses noir_rsa, which is
/// built on noir-lang bignum v0.8.0 (aliased `bignum_rsa` - distinct from the
/// zkpassport `bignum` the ECDSA path uses).

use crate::utils::check_zero_padding;
use bignum_rsa::{params::BigNumParams, RuntimeBigNum};
use rsa::rsa::verify_sha256_pkcs1v15;

/// Pack big-endian bytes into u128 limbs (15 bytes = 120 bits each) for bignum.
/// Vendored from zkpassport/circuits utils.
fn pack_be_bytes_into_u128s<let NBytes: u32, let N: u32, let MAX_FIELD_SIZE_IN_BYTES: u32>(
    x: [u8; NBytes],
) -> [u128; N] {
    let mut result = [0 as u128; N];

    let mut limb: Field = 0;
    let mut k = 0;
    for _j in 0..(MAX_FIELD_SIZE_IN_BYTES - (N * MAX_FIELD_SIZE_IN_BYTES - NBytes)) {
        limb *= 256;
        limb += x[k] as Field;
        k += 1;
    }
    std::as_witness(limb);

    result[N - 1] = limb as u128;

    for i in 1..N {
        let mut limb: Field = 0;
        for _j in 0..MAX_FIELD_SIZE_IN_BYTES {
            limb *= 256;
            limb += x[k] as Field;
            k += 1;
        }
        std::as_witness(limb);
        result[N - i - 1] = limb as u128;
    }

    result
}

/// Verify an RSA PKCS#1 v1.5 signature over SHA-256(data_to_sign[0..data_to_sign_len]).
pub fn verify_rsa_pkcs1_sha256<let KEY_BYTES: u32, let DATA_TO_SIGN_MAX_LEN: u32>(
    pubkey_bytes: [u8; KEY_BYTES],
    // Equivalent to [u8; KEY_BYTES]; spelled this way to match the expected
    // type of RuntimeBigNum::from_be_bytes (see zkpassport sig-check/rsa).
    sig_bytes: [u8; (((KEY_BYTES * 8) + 7) / 8)],
    redc_param_bytes: [u8; KEY_BYTES + 1],
    exponent: u32,
    data_to_sign: [u8; DATA_TO_SIGN_MAX_LEN],
    data_to_sign_len: u32,
) -> bool {
    assert(
        (KEY_BYTES == 512) | (KEY_BYTES == 256),
        "Only RSA-2048 and RSA-4096 moduli are supported",
    );
    // Bytes beyond data_to_sign_len must be zero so the prover can't smuggle data
    check_zero_padding(data_to_sign, data_to_sign_len);
    let msg_hash = sha256::sha256_var(data_to_sign, data_to_sign_len);

    let pubkey = pack_be_bytes_into_u128s::<KEY_BYTES, (KEY_BYTES + 14) / 15, 15>(pubkey_bytes);
    let redc_param =
        pack_be_bytes_into_u128s::<KEY_BYTES + 1, (KEY_BYTES + 14) / 15, 15>(redc_param_bytes);
    let params = BigNumParams::new(false, pubkey, redc_param);
    let signature = RuntimeBigNum::from_be_bytes(params, sig_bytes);

    verify_sha256_pkcs1v15::<_, KEY_BYTES * 8>(msg_hash, signature, exponent)
}
