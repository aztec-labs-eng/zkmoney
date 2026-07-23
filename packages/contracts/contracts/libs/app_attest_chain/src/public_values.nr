/// Public value extraction for App Attest certificate chain proofs.

use poseidon::poseidon2::Poseidon2;
use crate::constants::{
    CLIENT_DATA_CONTENT_LEN, CLIENT_DATA_GRUMPKIN_PK_X_OFFSET, CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET,
    CLIENT_DATA_MAX_LEN, CLIENT_DATA_TPK_M_X_OFFSET, CLIENT_DATA_TPK_M_Y_OFFSET,
    CLIENT_DATA_VERSION, CLIENT_DATA_VERSION_OFFSET,
};

global ROOT_CA_HASH_SEP: u32 = 4;

// Aztec v5 exposes only `tpk_m_hash` on-chain (not the tpk point), computed as
// `hash_public_key(point) = Poseidon2(DOM_SEP__SINGLE_PUBLIC_KEY_HASH, x, y)`.
// The proof binds tpk with the same domain separator so the SponsorZK FPC can
// compare the attested hash against the account's registered `tpk_m_hash`.
global TPK_M_HASH_SEP: u32 = 3452068255; // DOM_SEP__SINGLE_PUBLIC_KEY_HASH

/// Convert a 32-byte big-endian array to a Field element.
fn bytes_to_field(bytes: [u8; 32]) -> Field {
    let mut result: Field = 0;
    for i in 0..32 {
        result = result * 256 + bytes[i] as Field;
    }
    result
}

/// Pack a 48-byte array into two Field elements (31 + 17 bytes).
/// BN254 Fields hold at most 31 bytes safely.
fn pack_48_bytes(bytes: [u8; 48]) -> (Field, Field) {
    let mut hi: Field = 0;
    for i in 0..31 {
        hi = hi * 256 + bytes[i] as Field;
    }
    let mut lo: Field = 0;
    for i in 31..48 {
        lo = lo * 256 + bytes[i] as Field;
    }
    (hi, lo)
}

/// Assert the v2 DER client_data layout and extract the proof-bound public values.
pub fn extract_public_values(
    apple_root_key_x: [u8; 48],
    apple_root_key_y: [u8; 48],
    client_data: [u8; CLIENT_DATA_MAX_LEN],
) -> (Field, Field, Field, Field) {
    assert(client_data[0] == 0x30, "Invalid client_data DER tag");
    assert(client_data[1] == 0x81, "Invalid client_data DER length form");
    assert(client_data[2] == CLIENT_DATA_CONTENT_LEN, "Invalid client_data DER length");
    assert(client_data[CLIENT_DATA_VERSION_OFFSET] == 0, "Invalid client_data version");
    assert(client_data[CLIENT_DATA_VERSION_OFFSET + 1] == 0, "Invalid client_data version");
    assert(client_data[CLIENT_DATA_VERSION_OFFSET + 2] == 0, "Invalid client_data version");
    assert(
        client_data[CLIENT_DATA_VERSION_OFFSET + 3] == CLIENT_DATA_VERSION,
        "Invalid client_data version",
    );

    let mut pk_x_bytes = [0u8; 32];
    let mut pk_y_bytes = [0u8; 32];
    let mut tpk_m_x_bytes = [0u8; 32];
    let mut tpk_m_y_bytes = [0u8; 32];
    for i in 0..32 {
        pk_x_bytes[i] = client_data[CLIENT_DATA_GRUMPKIN_PK_X_OFFSET + i];
        pk_y_bytes[i] = client_data[CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET + i];
        tpk_m_x_bytes[i] = client_data[CLIENT_DATA_TPK_M_X_OFFSET + i];
        tpk_m_y_bytes[i] = client_data[CLIENT_DATA_TPK_M_Y_OFFSET + i];
    }
    let grumpkin_pk_x = bytes_to_field(pk_x_bytes);
    let grumpkin_pk_y = bytes_to_field(pk_y_bytes);
    let tpk_m_x = bytes_to_field(tpk_m_x_bytes);
    let tpk_m_y = bytes_to_field(tpk_m_y_bytes);
    let tpk_m_hash = Poseidon2::hash([TPK_M_HASH_SEP as Field, tpk_m_x, tpk_m_y], 3);

    let (root_x_hi, root_x_lo) = pack_48_bytes(apple_root_key_x);
    let (root_y_hi, root_y_lo) = pack_48_bytes(apple_root_key_y);
    let root_ca_hash = Poseidon2::hash(
        [root_x_hi, root_x_lo, root_y_hi, root_y_lo],
        ROOT_CA_HASH_SEP,
    );

    (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash)
}

fn test_root_keys() -> ([u8; 48], [u8; 48]) {
    let mut root_x = [0u8; 48];
    let mut root_y = [0u8; 48];
    root_x[47] = 5;
    root_y[47] = 6;
    (root_x, root_y)
}

fn test_client_data() -> [u8; CLIENT_DATA_MAX_LEN] {
    let mut client_data = [0u8; CLIENT_DATA_MAX_LEN];
    client_data[0] = 0x30;
    client_data[1] = 0x81;
    client_data[2] = CLIENT_DATA_CONTENT_LEN;
    client_data[CLIENT_DATA_GRUMPKIN_PK_X_OFFSET + 31] = 1;
    client_data[CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET + 31] = 2;
    client_data[CLIENT_DATA_TPK_M_X_OFFSET + 31] = 3;
    client_data[CLIENT_DATA_TPK_M_Y_OFFSET + 31] = 4;
    client_data[CLIENT_DATA_VERSION_OFFSET] = 0;
    client_data[CLIENT_DATA_VERSION_OFFSET + 1] = 0;
    client_data[CLIENT_DATA_VERSION_OFFSET + 2] = 0;
    client_data[CLIENT_DATA_VERSION_OFFSET + 3] = CLIENT_DATA_VERSION;
    client_data
}

#[test]
fn test_extract_public_values_from_v2_client_data() {
    let (root_x, root_y) = test_root_keys();
    let client_data = test_client_data();

    let (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash) =
        extract_public_values(root_x, root_y, client_data);

    assert_eq(grumpkin_pk_x, 1);
    assert_eq(grumpkin_pk_y, 2);
    assert_eq(tpk_m_hash, Poseidon2::hash([TPK_M_HASH_SEP as Field, 3, 4], 3));
    assert_eq(
        root_ca_hash,
        Poseidon2::hash([0 as Field, 5 as Field, 0 as Field, 6 as Field], ROOT_CA_HASH_SEP),
    );
}

#[test(should_fail_with = "Invalid client_data DER tag")]
fn test_extract_public_values_rejects_invalid_der_tag() {
    let (root_x, root_y) = test_root_keys();
    let mut client_data = test_client_data();
    client_data[0] = 0x31;

    extract_public_values(root_x, root_y, client_data);
}

#[test(should_fail_with = "Invalid client_data version")]
fn test_extract_public_values_rejects_invalid_version() {
    let (root_x, root_y) = test_root_keys();
    let mut client_data = test_client_data();
    client_data[CLIENT_DATA_VERSION_OFFSET + 3] = 1;

    extract_public_values(root_x, root_y, client_data);
}
