/// Auto-generated App Attest test fixtures.
/// DO NOT EDIT - regenerate with: npx tsx scripts/sync-app-attest-to-noir.mjs

pub struct AppAttestInput {
    pub backend_pub_key_x: [u8; 32],
    pub backend_pub_key_y: [u8; 32],
    pub signature: [Field; 4],
    pub date: u64,
    pub tx_index: u16,
    pub tpk_m_hash: [u8; 32],
}

// === APP ATTEST TEST HELPERS (AUTO-GENERATED) ===

/// App Attest fixture: Index at limit: tx_index=19 (MAX_DAILY_TX - 1, should pass)
pub fn setup_app_attest_index_at_limit() -> AppAttestInput {
    let pub_key_x_arr = [
        7, 46, 176, 185, 27, 179, 253, 97, 159, 12, 102, 254, 114, 141, 41, 78,
        66, 17, 218, 25, 118, 176, 240, 222, 197, 255, 67, 1, 224, 200, 148, 221,
    ];
    let pub_key_y_arr = [
        3, 229, 123, 48, 80, 252, 72, 154, 86, 79, 193, 168, 46, 169, 181, 239,
        115, 211, 84, 17, 24, 47, 253, 93, 118, 8, 80, 234, 101, 95, 248, 50,
    ];
    let signature_arr = [
        0x3ad23bdcef02d8d60f8acf4a1199e033,
        0x22a18f402aafe2eaeffcb74718297644,
        0x3f81ec21e626f7bcb9c7a137ca0ea248,
        0xfaa2d136155679e0e5e19886d99820a1,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260308,
        tx_index: 19,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Index over limit: tx_index=20 (should fail: exceeds daily limit)
pub fn setup_app_attest_index_over_limit() -> AppAttestInput {
    let pub_key_x_arr = [
        7, 46, 176, 185, 27, 179, 253, 97, 159, 12, 102, 254, 114, 141, 41, 78,
        66, 17, 218, 25, 118, 176, 240, 222, 197, 255, 67, 1, 224, 200, 148, 221,
    ];
    let pub_key_y_arr = [
        3, 229, 123, 48, 80, 252, 72, 154, 86, 79, 193, 168, 46, 169, 181, 239,
        115, 211, 84, 17, 24, 47, 253, 93, 118, 8, 80, 234, 101, 95, 248, 50,
    ];
    let signature_arr = [
        0x922fc63829e809e7e783db9a349670c2,
        0x1ee7cb93abdc5ecfe7bc095c13b4e074,
        0xa2c0fc8eae8b95bc03dd19f8b9217fec,
        0xdc565eb87a80a34b1f4f6563c98881f6,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260308,
        tx_index: 20,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Tampered date: signed date=20260308, passed date=20260309 (should fail)
pub fn setup_app_attest_tampered_date() -> AppAttestInput {
    let pub_key_x_arr = [
        7, 46, 176, 185, 27, 179, 253, 97, 159, 12, 102, 254, 114, 141, 41, 78,
        66, 17, 218, 25, 118, 176, 240, 222, 197, 255, 67, 1, 224, 200, 148, 221,
    ];
    let pub_key_y_arr = [
        3, 229, 123, 48, 80, 252, 72, 154, 86, 79, 193, 168, 46, 169, 181, 239,
        115, 211, 84, 17, 24, 47, 253, 93, 118, 8, 80, 234, 101, 95, 248, 50,
    ];
    let signature_arr = [
        0xe00a6377aee1056222700717e49ce051,
        0xd5d8b65fdfa618889afc22e4c48ea52,
        0xbe7d2eab5e9d44d98ed7d5ea13001401,
        0xd9f6c15d6a6bffd542b6fb7a3bb4a20f,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260309,
        tx_index: 0,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Tampered index: signed tx_index=5, passed tx_index=0 (should fail)
pub fn setup_app_attest_tampered_index() -> AppAttestInput {
    let pub_key_x_arr = [
        7, 46, 176, 185, 27, 179, 253, 97, 159, 12, 102, 254, 114, 141, 41, 78,
        66, 17, 218, 25, 118, 176, 240, 222, 197, 255, 67, 1, 224, 200, 148, 221,
    ];
    let pub_key_y_arr = [
        3, 229, 123, 48, 80, 252, 72, 154, 86, 79, 193, 168, 46, 169, 181, 239,
        115, 211, 84, 17, 24, 47, 253, 93, 118, 8, 80, 234, 101, 95, 248, 50,
    ];
    let signature_arr = [
        0x48cb6468968efd761867a6f3375b3a2c,
        0xec3b7e5af01c49d0e6d7a56bd529d4b,
        0x5a072fb8482ffc8627292601a316d671,
        0x45f63fb1c608e04e4c96a143448b7027,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260308,
        tx_index: 0,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Valid happy path: date=20260308, tx_index=0
pub fn setup_app_attest_valid() -> AppAttestInput {
    let pub_key_x_arr = [
        7, 46, 176, 185, 27, 179, 253, 97, 159, 12, 102, 254, 114, 141, 41, 78,
        66, 17, 218, 25, 118, 176, 240, 222, 197, 255, 67, 1, 224, 200, 148, 221,
    ];
    let pub_key_y_arr = [
        3, 229, 123, 48, 80, 252, 72, 154, 86, 79, 193, 168, 46, 169, 181, 239,
        115, 211, 84, 17, 24, 47, 253, 93, 118, 8, 80, 234, 101, 95, 248, 50,
    ];
    let signature_arr = [
        0x96d287847cf74055919e7803d954d9c2,
        0xa6ab478a00349421cc866ee6ba8d1dd,
        0x7a6b3797b2f6077950815bf7c3849803,
        0x63e42a5f700803eba22c239131378968,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260308,
        tx_index: 0,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Valid mid-index: tx_index=10
pub fn setup_app_attest_valid_mid_index() -> AppAttestInput {
    let pub_key_x_arr = [
        7, 46, 176, 185, 27, 179, 253, 97, 159, 12, 102, 254, 114, 141, 41, 78,
        66, 17, 218, 25, 118, 176, 240, 222, 197, 255, 67, 1, 224, 200, 148, 221,
    ];
    let pub_key_y_arr = [
        3, 229, 123, 48, 80, 252, 72, 154, 86, 79, 193, 168, 46, 169, 181, 239,
        115, 211, 84, 17, 24, 47, 253, 93, 118, 8, 80, 234, 101, 95, 248, 50,
    ];
    let signature_arr = [
        0x1eb9dcc259a309bee45433944a14c629,
        0xda15e56405f5519aecd798a8aab9a38,
        0x9ed1dbaa7313bcacbbe4267702f38094,
        0x5d46a18fd2bc74597675050d759f2d92,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260308,
        tx_index: 10,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Wrong key: valid signature but wrong backend pubkey (should fail)
pub fn setup_app_attest_wrong_key() -> AppAttestInput {
    let pub_key_x_arr = [
        10, 81, 192, 104, 10, 67, 3, 231, 38, 207, 177, 197, 133, 73, 135, 18,
        202, 164, 173, 146, 237, 126, 255, 147, 101, 27, 59, 249, 184, 113, 68, 203,
    ];
    let pub_key_y_arr = [
        1, 195, 255, 166, 40, 72, 160, 131, 232, 188, 155, 195, 121, 6, 78, 253,
        29, 73, 41, 172, 15, 200, 6, 94, 225, 149, 95, 67, 68, 223, 43, 225,
    ];
    let signature_arr = [
        0xb613fedf26328bb883d17bc832d124c0,
        0x676efcb80374d44c8c295dccac07279,
        0xe9e659368cc352cbffe57fee7e07f612,
        0x2049af27706ca03876f49ee5dfa55e40,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        date: 20260308,
        tx_index: 0,
        tpk_m_hash: tpk_m_hash_arr,
    }
}
// === END APP ATTEST TEST HELPERS ===
