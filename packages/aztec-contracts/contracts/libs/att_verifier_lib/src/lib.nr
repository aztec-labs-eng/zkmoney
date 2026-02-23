mod tests;
use dep::poseidon::poseidon2::Poseidon2;
use sha256::sha256_var;
use string_search::{StringBody, StringBody1024, SubString, SubString1024};

global MAX_URL_LEN: u32 = 1024;
global MAX_CONTENT_LEN: u32 = 1000;


pub fn verify_attestation_hashing(
    public_key_x: [u8; 32],
    public_key_y: [u8; 32],
    hash: [u8; 32],
    signature: [u8; 64],
    request_url: BoundedVec<u8, MAX_URL_LEN>,
    allowed_url: BoundedVec<u8, MAX_URL_LEN>,
    data_hash: [u8; 32],
    plain_json_response_content: BoundedVec<u8, MAX_CONTENT_LEN>,
) -> (Field, Field) {
    // 1. Check signature
    assert(std::ecdsa_secp256k1::verify_signature(public_key_x, public_key_y, signature, hash));

    // 2. Check that the request_url starts with the allowed_url
    let request_url_haystack: StringBody1024 =
        StringBody::new(request_url.storage(), request_url.len());
    let needle: SubString1024 = SubString::new(allowed_url.storage(), allowed_url.len());

    let (result, match_position): (bool, u32) = request_url_haystack.substring_match(needle);

    // A match result is only valid if the match position is 0 (i.e., the allowed_url is a prefix of request_url)
    assert(result & (match_position == 0), "URL check failed");

    let mut hash_input: [Field; MAX_URL_LEN] = [0; MAX_URL_LEN];
    for j in 0..MAX_URL_LEN {
        if j < allowed_url.len() {
            hash_input[j] = allowed_url.storage()[j] as Field;
        }
    }
    // TODO when larger storage size in contract is supported, hashing is not needed anymore
    // TODO can we hash without the padding of zeroes?
    let allowed_url_match = Poseidon2::hash(hash_input, MAX_URL_LEN);

    // 3. Hash plain_json_response and check with input hash
    let computed_hash = sha256_var(
        plain_json_response_content.storage(),
        plain_json_response_content.len() as u64,
    );
    assert(computed_hash == data_hash);

    // Convert data_hash bytes to Field (big-endian interpretation, same as Fr.fromBuffer in TypeScript)
    let mut data_hash_field: Field = 0;
    for i in 0..32 {
        data_hash_field = data_hash_field * 256 + data_hash[i] as Field;
    }

    (allowed_url_match, data_hash_field)
}
