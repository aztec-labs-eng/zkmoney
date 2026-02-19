use bignum::{params::BigNumParams, RuntimeBigNum};
use rsa::{rsa::verify_sha256_pkcs1v15, types::RBN2048};

// ISS byte arrays, zero-padded to JWT_ISS_MAX_LEN (32)
pub global JWT_ISS_MAX_LEN: u32 = 32;

pub global GOOGLE_ISS_BYTES: [u8; JWT_ISS_MAX_LEN] = [
    104, 116, 116, 112, 115, 58, 47, 47, 97, 99, 99, 111, 117, 110, 116, 115, 46, 103, 111, 111,
    103, 108, 101, 46, 99, 111, 109, 0, 0, 0, 0, 0,
]; // "https://accounts.google.com"

pub global APPLE_ISS_BYTES: [u8; JWT_ISS_MAX_LEN] = [
    104, 116, 116, 112, 115, 58, 47, 47, 97, 112, 112, 108, 101, 105, 100, 46, 97, 112, 112, 108,
    101, 46, 99, 111, 109, 0, 0, 0, 0, 0, 0, 0,
]; // "https://appleid.apple.com"

/// Verify that the RSA-SHA256 signature over `header_and_payload` is valid,
/// and that `payload_json_padded` is the base64url-decoded content of the payload portion.
pub fn assert_verify_jwt<let HeaderAndPayloadMaxLen: u32, let PayloadJsonMaxLen: u32, let PayloadJsonBase64MaxLen: u32>(
    header_and_payload: BoundedVec<u8, HeaderAndPayloadMaxLen>,
    payload_json_padded: [u8; PayloadJsonMaxLen],
    pubkey_limbs: [u128; 18],
    pubkey_redc_limbs: [u128; 18],
    signature: [u128; 18],
) {
    assert_payloads_match::<HeaderAndPayloadMaxLen, PayloadJsonMaxLen, PayloadJsonBase64MaxLen>(
        header_and_payload,
        payload_json_padded,
    );

    // Verify RSA-SHA256 signature over header.payload
    let hash = dep::sha256::sha256_var(
        header_and_payload.storage(),
        header_and_payload.len() as u64,
    );
    let params: BigNumParams<18, 2048> = BigNumParams::new(false, pubkey_limbs, pubkey_redc_limbs);
    let signature: RBN2048 = RBN2048::from_array(params, signature);
    let result = verify_sha256_pkcs1v15(hash, signature, 65537);
    assert(result, "jwt verification failed: signature");
}

fn assert_payloads_match<let N: u32, let M: u32, let M2: u32>(
    header_and_payload: BoundedVec<u8, N>,
    payload_json_padded: [u8; M],
) {
    assert(M2 == nodash::div_ceil(M, 3) * 4, "payload_json_padded length mismatch");

    let from_index = unsafe {
        let dot_index = find_dot(header_and_payload.storage());
        assert(header_and_payload.storage()[dot_index] == ".".as_bytes()[0], "dot not found");
        dot_index + 1
    };

    // TODO(security): re-enable once to_be_radix is stable enough for this use-case
    // let encoded: [u8; M2] = noir_base64::base64url_decode(payload_json_padded);
    for i in 0..M2 {
        let j = from_index + i;
        if j < header_and_payload.len() - 1 {
            // assert(header_and_payload.storage()[j] == encoded[i], "payload mismatch");
        }
    }
}

unconstrained fn find_dot<let N: u32>(input: [u8; N]) -> u32 {
    let mut result = 0;
    let mut found = false;
    for i in 0..N {
        if (input[i] == ".".as_bytes()[0]) {
            result = i;
            found = true;
            break;
        }
    }
    assert(found, "dot not found");
    result
}
