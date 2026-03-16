/// Auto-generated App Attest test fixtures.
/// DO NOT EDIT - regenerate with: npx tsx scripts/sync-app-attest-to-noir.mjs

pub struct AppAttestInput {
    pub backend_pub_key_x: [u8; 32],
    pub backend_pub_key_y: [u8; 32],
    pub signature: [u8; 64],
    pub valid_until: u64,
    pub tx_index: u16,
    pub user_id_hash: [u8; 32],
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
        14, 143, 48, 45, 235, 144, 50, 31, 33, 94, 67, 177, 30, 198, 79, 228,
        88, 175, 102, 38, 99, 107, 104, 17, 207, 155, 37, 96, 183, 110, 74, 51,
        111, 246, 8, 235, 63, 236, 42, 17, 2, 98, 166, 79, 255, 176, 217, 46,
        57, 14, 49, 16, 23, 192, 229, 22, 160, 144, 173, 93, 61, 34, 114, 220,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100800,
        tx_index: 19,
        user_id_hash: user_id_hash_arr,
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
        11, 51, 10, 13, 230, 1, 28, 211, 40, 46, 9, 22, 151, 59, 86, 205,
        152, 178, 23, 80, 183, 198, 24, 141, 156, 2, 71, 52, 79, 134, 61, 16,
        223, 199, 20, 193, 166, 115, 144, 50, 200, 39, 0, 28, 60, 123, 16, 118,
        166, 180, 155, 213, 245, 98, 101, 252, 81, 125, 185, 86, 215, 244, 76, 8,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100800,
        tx_index: 20,
        user_id_hash: user_id_hash_arr,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Tampered valid_until: signed valid_until=1773100800, passed valid_until=1773100900 (should fail)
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
        8, 0, 68, 122, 53, 244, 202, 85, 142, 228, 234, 62, 137, 140, 16, 228,
        245, 160, 73, 119, 35, 195, 137, 197, 166, 3, 58, 121, 212, 24, 132, 17,
        145, 225, 43, 55, 99, 89, 231, 202, 87, 138, 208, 123, 179, 60, 95, 115,
        84, 163, 143, 197, 153, 111, 118, 23, 108, 3, 24, 159, 17, 220, 165, 63,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100900,
        tx_index: 0,
        user_id_hash: user_id_hash_arr,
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
        44, 238, 241, 208, 40, 93, 77, 187, 130, 100, 190, 91, 44, 27, 112, 108,
        105, 211, 44, 105, 209, 142, 156, 222, 75, 247, 169, 223, 55, 228, 248, 193,
        0, 245, 160, 142, 216, 212, 151, 214, 223, 30, 115, 13, 131, 255, 236, 201,
        191, 112, 69, 41, 194, 166, 130, 218, 141, 160, 106, 68, 133, 6, 94, 85,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100800,
        tx_index: 0,
        user_id_hash: user_id_hash_arr,
        tpk_m_hash: tpk_m_hash_arr,
    }
}

/// App Attest fixture: Valid happy path: valid_until=1773100800, tx_index=0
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
        18, 62, 80, 52, 76, 208, 254, 118, 224, 235, 17, 75, 184, 9, 118, 140,
        40, 168, 153, 57, 136, 245, 249, 157, 238, 56, 86, 126, 99, 38, 195, 231,
        79, 154, 213, 89, 195, 0, 12, 39, 141, 210, 52, 204, 229, 4, 85, 202,
        91, 183, 154, 58, 200, 227, 52, 205, 86, 161, 7, 98, 49, 235, 168, 60,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100800,
        tx_index: 0,
        user_id_hash: user_id_hash_arr,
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
        40, 213, 131, 205, 160, 37, 203, 188, 179, 179, 119, 125, 75, 196, 163, 177,
        229, 79, 171, 189, 25, 67, 0, 179, 236, 223, 138, 190, 128, 126, 57, 160,
        54, 219, 63, 18, 166, 136, 187, 127, 0, 70, 77, 64, 200, 116, 229, 82,
        160, 33, 235, 51, 96, 224, 251, 222, 166, 165, 169, 253, 105, 233, 153, 60,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100800,
        tx_index: 10,
        user_id_hash: user_id_hash_arr,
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
        10, 58, 74, 93, 171, 131, 116, 138, 193, 31, 84, 238, 46, 237, 180, 22,
        2, 161, 218, 124, 10, 219, 234, 87, 189, 186, 223, 144, 67, 200, 228, 33,
        49, 105, 188, 194, 191, 111, 239, 191, 198, 81, 142, 181, 60, 7, 237, 50,
        158, 237, 154, 6, 46, 26, 117, 146, 105, 190, 217, 105, 132, 20, 174, 212,
    ];
    let user_id_hash_arr = [
        205, 249, 52, 152, 19, 90, 111, 28, 186, 125, 231, 25, 39, 139, 39, 183,
        221, 153, 53, 71, 238, 196, 18, 116, 146, 252, 148, 195, 94, 63, 191, 176,
    ];
    let tpk_m_hash_arr = [
        173, 82, 68, 227, 135, 77, 16, 1, 238, 74, 58, 233, 165, 72, 52, 184,
        88, 56, 97, 153, 248, 154, 222, 188, 231, 124, 141, 151, 142, 172, 205, 95,
    ];

    AppAttestInput {
        backend_pub_key_x: pub_key_x_arr,
        backend_pub_key_y: pub_key_y_arr,
        signature: signature_arr,
        valid_until: 1773100800,
        tx_index: 0,
        user_id_hash: user_id_hash_arr,
        tpk_m_hash: tpk_m_hash_arr,
    }
}
// === END APP ATTEST TEST HELPERS ===
