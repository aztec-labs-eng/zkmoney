/// Auto-generated App Attest test fixtures.
/// DO NOT EDIT - regenerate with: npx tsx scripts/sync-app-attest-to-noir.mjs

pub struct AppAttestInput {
    pub backend_pub_key_x: [u8; 32],
    pub backend_pub_key_y: [u8; 32],
    pub signature: [u8; 64],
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
        32, 138, 90, 54, 87, 11, 186, 166, 160, 72, 175, 26, 98, 48, 28, 213,
        188, 151, 133, 58, 96, 186, 23, 115, 184, 170, 254, 20, 5, 19, 195, 131,
        41, 11, 171, 215, 34, 91, 109, 222, 162, 60, 97, 244, 188, 134, 229, 203,
        193, 180, 123, 245, 105, 43, 194, 133, 24, 34, 114, 80, 83, 25, 177, 182,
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
        16, 7, 98, 92, 29, 204, 36, 103, 155, 12, 22, 18, 67, 161, 99, 253,
        111, 91, 203, 61, 79, 182, 55, 96, 78, 117, 221, 141, 7, 202, 211, 85,
        191, 141, 19, 199, 208, 98, 155, 33, 55, 133, 136, 37, 243, 11, 211, 90,
        111, 185, 73, 10, 165, 143, 252, 162, 230, 233, 237, 108, 194, 241, 243, 151,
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
        27, 120, 7, 52, 251, 121, 190, 87, 81, 75, 249, 131, 73, 28, 19, 72,
        7, 192, 178, 121, 92, 224, 240, 116, 247, 221, 134, 70, 188, 138, 78, 166,
        153, 18, 194, 128, 243, 217, 129, 225, 108, 74, 138, 243, 0, 133, 242, 108,
        163, 196, 98, 171, 72, 127, 137, 61, 245, 191, 38, 60, 205, 184, 92, 81,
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
        45, 24, 155, 240, 194, 84, 207, 77, 185, 33, 224, 154, 69, 120, 233, 78,
        231, 231, 233, 120, 52, 196, 189, 181, 87, 116, 48, 146, 83, 39, 212, 4,
        101, 248, 180, 7, 82, 29, 107, 168, 188, 12, 62, 245, 139, 110, 151, 251,
        147, 235, 3, 149, 93, 59, 7, 185, 69, 187, 64, 165, 57, 223, 211, 78,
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
        44, 81, 28, 36, 211, 231, 207, 206, 162, 101, 53, 162, 170, 175, 221, 51,
        155, 180, 1, 79, 96, 8, 183, 190, 225, 116, 212, 81, 111, 212, 154, 29,
        9, 114, 208, 67, 213, 174, 155, 246, 98, 188, 197, 202, 139, 14, 88, 149,
        218, 234, 43, 97, 129, 89, 89, 155, 168, 177, 136, 37, 42, 133, 69, 40,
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
        10, 41, 75, 203, 17, 120, 19, 104, 33, 166, 155, 100, 67, 28, 78, 89,
        36, 197, 208, 117, 38, 42, 30, 104, 174, 158, 118, 157, 216, 174, 157, 6,
        182, 106, 108, 227, 190, 192, 61, 12, 216, 118, 28, 237, 255, 158, 137, 61,
        28, 60, 223, 119, 56, 240, 142, 80, 142, 197, 144, 10, 160, 238, 190, 77,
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
        30, 226, 231, 129, 218, 8, 217, 212, 161, 83, 95, 47, 142, 234, 81, 179,
        18, 204, 34, 238, 195, 86, 52, 201, 7, 249, 184, 178, 255, 179, 0, 127,
        215, 122, 11, 69, 177, 144, 49, 17, 85, 71, 87, 104, 128, 77, 214, 204,
        178, 195, 5, 127, 134, 80, 226, 104, 246, 158, 245, 191, 226, 7, 176, 196,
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
