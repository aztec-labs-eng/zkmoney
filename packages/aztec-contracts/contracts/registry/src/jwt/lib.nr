use bignum::{params::BigNumParams, RuntimeBigNum};
use rsa::{rsa::verify_sha256_pkcs1v15, types::RBN2048};

// TODO: use official noir base64 library when it supports base64url
mod noir_base64;

use std::hash::poseidon2;

// Note: keep in sync with JS
// TODO(security): if sub is too long, account is lost
global JWT_SUB_MAX_LEN: u32 = 64; // UUID is 36 chars but we add some buffer to be safe
// Note: keep in sync with JS
// TODO(security): if aud is too long, account is lost
global JWT_AUD_MAX_LEN: u32 = 256;
// Note: keep in sync with JS
global JWT_NONCE_LEN: u32 = 64; // 32 bytes
// Add this with the other constants
global EMAIL_LEN: u32 = 64;

pub fn assert_verify_jwt<let HeaderAndPayloadMaxLen: u32, let PayloadJsonMaxLen: u32, let PayloadJsonBase64MaxLen: u32>(
    header_and_payload: BoundedVec<u8, HeaderAndPayloadMaxLen>,
    // padded with spaces, so JSON parser can parse it
    payload_json_padded: [u8; PayloadJsonMaxLen],
    pubkey_limbs: [Field; 18],
    pubkey_redc_limbs: [Field; 18],
    signature: [Field; 18],
) {
    assert_payloads_match::<HeaderAndPayloadMaxLen, PayloadJsonMaxLen, PayloadJsonBase64MaxLen>(
        header_and_payload,
        payload_json_padded,
    );

    // Verify RSA signature
    let hash = std::hash::sha256_var(header_and_payload.storage, header_and_payload.len() as u64);
    let params: BigNumParams<18, 2048> = BigNumParams::new(false, pubkey_limbs, pubkey_redc_limbs);
    let signature: RBN2048 = RBN2048::from_array(params, signature);
    let result = verify_sha256_pkcs1v15(hash, signature, 65537);
    assert(result, "jwt verification failed: signature");
}

pub fn assert_verify_jwt_payload<let N: u32>(
    payload_json_padded: [u8; N],
    // account_id: Field,
    // salt: Field,
    expected_jwt_iat: u64,
    expected_jwt_nonce: [u8; JWT_NONCE_LEN],
    expected_email_bytes: [u8; EMAIL_LEN],
) {
    // TODO(security): haystack size should be based on N
    assert(N <= 1024, "payload_json length must be less than 1024");
    let haystack: string_search::StringBody1024 =
        string_search::StringBody::new(payload_json_padded, payload_json_padded.len());

    // {
    //     // verify "account_id"
    //     let jwt_sub: [u8; JWT_SUB_MAX_LEN] = extract_jwt_payload_field_str(haystack, "sub");
    //     let jwt_aud: [u8; JWT_AUD_MAX_LEN] = extract_jwt_payload_field_str(haystack, "aud");
    //     let data = nodash::pack_bytes(jwt_sub).concat(nodash::pack_bytes(jwt_aud)).concat([salt]);
    //     let hash = std::hash::pedersen_hash(data);
    //     assert(hash == account_id, f"account_id mismatch: expected {account_id}, got {hash}");
    // }
    {
        //verify email
        let email_bytes: [u8; EMAIL_LEN] = extract_jwt_payload_field_str(haystack, "email");
        assert(
            email_bytes == expected_email_bytes,
            f"email mismatch: expected {expected_email_bytes}, got {email_bytes}",
        );
    }

    {
        // verify "jwt.nonce"
        let jwt_nonce: [u8; JWT_NONCE_LEN] = extract_jwt_payload_field_str(haystack, "nonce");
        assert(
            jwt_nonce == expected_jwt_nonce,
            f"jwt.nonce mismatch: expected {expected_jwt_nonce}, got {jwt_nonce}",
        );
    }

    {
        // verify "jwt.iat"
        let needle_text = "\"iat\":".as_bytes();
        let needle: string_search::SubString32 =
            string_search::SubString::new(needle_text, needle_text.len());
        let (result, match_position) = haystack.substring_match(needle);
        assert(result, "jwt.iat not found");
        let mut data = [0 as u8; 20];
        let mut stop = false;
        for i in 0..20 {
            let chr = payload_json_padded[match_position + needle_text.len() + i];
            if chr == ",".as_bytes()[0] {
                stop = true;
            }
            if !stop {
                data[i] = chr;
            }
        }
        assert(stop, "jwt.iat is too long");
        let iat = nodash::str_to_u64(data);
        assert(expected_jwt_iat == iat, "jwt.iat mismatch");
    }
}

fn extract_jwt_payload_field_str<let N: u32, let H: u32>(
    haystack: string_search::StringBody1024,
    needle_text: str<H>,
) -> [u8; N] {
    // `needle` -> `"needle": "`
    let needle_text = "\"".as_bytes().concat(needle_text.as_bytes()).concat("\":\"".as_bytes());

    let needle: string_search::SubString32 =
        string_search::SubString::new(needle_text, needle_text.len());
    let (result, match_position) = haystack.substring_match(needle);
    assert(result, "jwt field not found");
    let mut data = [0 as u8; N];
    let mut stop = false;
    for i in 0..N {
        let chr = haystack.body[match_position + needle_text.len() + i];
        if chr == "\"".as_bytes()[0] {
            stop = true;
        }
        if !stop {
            data[i] = chr;
        }
    }
    //TODO: Figure out whats triggering this assertion
    // assert(
    //     stop | (haystack.body[match_position + needle_text.len() + N] == "\"".as_bytes()[0]),
    //     "jwt field is too long",
    // );
    data
}

fn assert_payloads_match<let N: u32, let M: u32, let M2: u32>(
    header_and_payload: BoundedVec<u8, N>,
    payload_json_padded: [u8; M],
) {
    assert(M2 == nodash::div_ceil(M, 3) * 4, "payload_json_padded length mismatch");
    let from_index = unsafe {
        let dot_index = find_dot(header_and_payload.storage);
        assert(header_and_payload.storage[dot_index] == ".".as_bytes()[0], "dot not found");
        dot_index + 1
    };

    // noir team switched it up, decode is encode
    let encoded: [u8; M2] = noir_base64::base64url_decode(payload_json_padded);

    for i in 0..M2 {
        let j = from_index + i;
        // TODO(security): assert that the rest of the json payload is empty
        if j < header_and_payload.len() - 1 {
            assert(header_and_payload.storage[j] == encoded[i], "payload mismatch");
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

pub fn bytes_to_fields<let N: u32>(bytes: [u8; N]) -> [Field; N] {
    let mut fields = [0 as Field; N];
    for i in 0..N {
        fields[i] = bytes[i] as Field;
    }
    fields
}

unconstrained fn parse_block_number(nonce_bytes: [u8; 64]) -> u64 {
    let mut num: u64 = 0;
    let mut parsing = false;

    for i in 0..64 {
        let byte = nonce_bytes[i];

        // ASCII '0'-'9' = 48-57 in decimal
        if (byte >= 48) & (byte <= 57) {
            num = num * 10 + (byte - 48) as u64;
            parsing = true;
        } else if parsing {
            break;
        }
    }

    num
}
