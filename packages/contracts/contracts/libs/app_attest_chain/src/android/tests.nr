/// Unit tests for the Android Key Attestation helpers.

use crate::android::{
    extract_public_values_android, get_app_id_from_credential_tbs,
    get_key_origin_from_credential_tbs,
};
use crate::android::constants::{ANDROID_KEY_ORIGIN_GENERATED, ANDROID_ROOT_KEY_BYTES};
use crate::constants::{
    CLIENT_DATA_CONTENT_LEN, CLIENT_DATA_GRUMPKIN_PK_X_OFFSET, CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET,
    CLIENT_DATA_MAX_LEN, CLIENT_DATA_TPK_M_X_OFFSET, CLIENT_DATA_TPK_M_Y_OFFSET,
    CLIENT_DATA_VERSION, CLIENT_DATA_VERSION_OFFSET,
};
use poseidon::poseidon2::Poseidon2;

/// Real Android Key Attestation credential TBS (app.zkpassport.zkpassport,
/// StrongBox, origin GENERATED), lifted from zkpassport/circuits
/// src/ts/tests/fixtures/facematch.ts (android_strict_mode_dev.credential_tbs).
fn fixture_credential_tbs() -> [u8; 1000] {
    [
        48, 130, 2, 94, 160, 3, 2, 1, 2, 2, 1, 1, 48, 10, 6, 8, 42, 134, 72, 206, 61, 4, 3, 2, 48,
        63, 49, 18, 48, 16, 6, 3, 85, 4, 10, 19, 9, 83, 116, 114, 111, 110, 103, 66, 111, 120, 49,
        41, 48, 39, 6, 3, 85, 4, 3, 19, 32, 50, 49, 52, 51, 102, 57, 50, 48, 98, 56, 54, 101, 51,
        52, 98, 100, 100, 54, 53, 99, 99, 54, 97, 101, 100, 101, 50, 48, 55, 101, 48, 102, 48, 30,
        23, 13, 55, 48, 48, 49, 48, 49, 48, 48, 48, 48, 48, 48, 90, 23, 13, 52, 56, 48, 49, 48, 49,
        48, 48, 48, 48, 48, 48, 90, 48, 31, 49, 29, 48, 27, 6, 3, 85, 4, 3, 19, 20, 65, 110, 100,
        114, 111, 105, 100, 32, 75, 101, 121, 115, 116, 111, 114, 101, 32, 75, 101, 121, 48, 89, 48,
        19, 6, 7, 42, 134, 72, 206, 61, 2, 1, 6, 8, 42, 134, 72, 206, 61, 3, 1, 7, 3, 66, 0, 4, 76,
        142, 161, 132, 148, 71, 101, 172, 205, 118, 196, 252, 134, 68, 108, 217, 41, 187, 27, 245,
        211, 127, 239, 23, 90, 158, 82, 131, 76, 230, 52, 132, 218, 17, 82, 102, 252, 97, 145, 180,
        238, 160, 223, 173, 161, 228, 153, 42, 43, 235, 77, 179, 74, 99, 166, 229, 117, 224, 235,
        44, 248, 2, 249, 83, 163, 130, 1, 105, 48, 130, 1, 101, 48, 14, 6, 3, 85, 29, 15, 1, 1, 255,
        4, 4, 3, 2, 7, 128, 48, 130, 1, 81, 6, 10, 43, 6, 1, 4, 1, 214, 121, 2, 1, 17, 4, 130, 1,
        65, 48, 130, 1, 61, 2, 2, 1, 44, 10, 1, 2, 2, 2, 1, 44, 10, 1, 2, 4, 36, 100, 98, 57, 48,
        48, 97, 49, 97, 45, 97, 55, 50, 99, 45, 52, 55, 49, 98, 45, 56, 98, 54, 102, 45, 55, 53, 51,
        49, 100, 48, 57, 100, 50, 55, 97, 102, 4, 0, 48, 91, 191, 133, 61, 8, 2, 6, 1, 153, 227,
        140, 96, 168, 191, 133, 69, 75, 4, 73, 48, 71, 49, 33, 48, 31, 4, 25, 97, 112, 112, 46, 122,
        107, 112, 97, 115, 115, 112, 111, 114, 116, 46, 122, 107, 112, 97, 115, 115, 112, 111, 114,
        116, 2, 2, 3, 135, 49, 34, 4, 32, 250, 198, 23, 69, 220, 9, 3, 120, 111, 185, 237, 230, 42,
        150, 43, 57, 159, 115, 72, 240, 187, 111, 137, 155, 131, 50, 102, 117, 145, 3, 59, 156, 48,
        129, 167, 161, 8, 49, 6, 2, 1, 2, 2, 1, 3, 162, 3, 2, 1, 3, 163, 4, 2, 2, 1, 0, 165, 8, 49,
        6, 2, 1, 4, 2, 1, 6, 170, 3, 2, 1, 1, 191, 131, 119, 2, 5, 0, 191, 133, 62, 3, 2, 1, 0, 191,
        133, 64, 76, 48, 74, 4, 32, 0, 63, 26, 222, 157, 71, 110, 97, 43, 0, 242, 152, 62, 106, 215,
        220, 209, 94, 106, 128, 204, 45, 187, 0, 141, 167, 214, 131, 158, 215, 58, 143, 1, 1, 255,
        10, 1, 0, 4, 32, 127, 211, 148, 157, 174, 28, 18, 161, 19, 217, 129, 202, 208, 201, 188, 37,
        85, 14, 231, 194, 41, 247, 184, 251, 176, 151, 50, 164, 224, 109, 74, 2, 191, 133, 65, 5, 2,
        3, 2, 34, 224, 191, 133, 66, 5, 2, 3, 3, 22, 169, 191, 133, 78, 6, 2, 4, 1, 52, 218, 9, 191,
        133, 79, 6, 2, 4, 1, 52, 218, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]
}

fn test_root_modulus() -> [u8; ANDROID_ROOT_KEY_BYTES] {
    // Last byte of the first 31-byte chunk and last byte of the modulus:
    // packs to fields[0] = 7 and fields[16] = 9.
    let mut modulus = [0u8; ANDROID_ROOT_KEY_BYTES];
    modulus[30] = 7;
    modulus[511] = 9;
    modulus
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
    client_data[CLIENT_DATA_VERSION_OFFSET + 3] = CLIENT_DATA_VERSION;
    client_data
}

#[test]
fn test_get_app_id_from_fixture_tbs() {
    let tbs = fixture_credential_tbs();
    let (app_id, app_id_length): ([u8; 32], u32) = get_app_id_from_credential_tbs(tbs);
    assert_eq(app_id_length, 25);
    // "app.zkpassport.zkpassport"
    let expected = "app.zkpassport.zkpassport".as_bytes();
    for i in 0..25 {
        assert_eq(app_id[i], expected[i]);
    }
    for i in 25..32 {
        assert_eq(app_id[i], 0);
    }
}

#[test]
fn test_get_key_origin_from_fixture_tbs() {
    let tbs = fixture_credential_tbs();
    assert_eq(get_key_origin_from_credential_tbs(tbs), ANDROID_KEY_ORIGIN_GENERATED);
}

#[test]
fn test_extract_public_values_android_packing() {
    let (grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash) =
        extract_public_values_android(test_root_modulus(), test_client_data());

    assert_eq(grumpkin_pk_x, 1);
    assert_eq(grumpkin_pk_y, 2);
    assert_eq(tpk_m_hash, Poseidon2::hash([3 as Field, 4 as Field], 2));
    let mut expected_fields = [0 as Field; 17];
    expected_fields[0] = 7;
    expected_fields[16] = 9;
    assert_eq(root_ca_hash, Poseidon2::hash(expected_fields, 17));
}

#[test(should_fail_with = "Invalid client_data DER tag")]
fn test_extract_public_values_android_rejects_invalid_der_tag() {
    let mut client_data = test_client_data();
    client_data[0] = 0x31;
    let _ = extract_public_values_android(test_root_modulus(), client_data);
}

#[test(should_fail_with = "Invalid client_data version")]
fn test_extract_public_values_android_rejects_invalid_version() {
    let mut client_data = test_client_data();
    client_data[CLIENT_DATA_VERSION_OFFSET + 3] = 1;
    let _ = extract_public_values_android(test_root_modulus(), client_data);
}
