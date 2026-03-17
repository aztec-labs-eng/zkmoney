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
        26, 48, 104, 4, 177, 241, 205, 105, 81, 226, 208, 241, 50, 251, 163, 108,
        82, 71, 22, 29, 56, 135, 173, 237, 15, 85, 114, 23, 31, 243, 215, 18,
        252, 164, 90, 223, 76, 117, 3, 201, 127, 235, 48, 175, 225, 109, 104, 250,
        239, 148, 78, 201, 109, 77, 102, 211, 133, 95, 11, 150, 237, 91, 17, 141,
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
        13, 114, 254, 156, 235, 55, 110, 250, 69, 152, 234, 52, 19, 96, 247, 3,
        122, 11, 232, 48, 37, 255, 239, 178, 107, 252, 75, 125, 164, 60, 92, 57,
        194, 142, 150, 122, 205, 157, 177, 95, 41, 85, 32, 48, 233, 54, 192, 57,
        157, 69, 206, 85, 231, 148, 82, 202, 31, 231, 101, 143, 33, 169, 79, 131,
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
        18, 192, 0, 77, 122, 8, 206, 128, 224, 190, 53, 197, 43, 35, 231, 185,
        67, 181, 100, 205, 235, 153, 101, 9, 110, 149, 97, 127, 133, 2, 76, 40,
        107, 240, 139, 143, 130, 36, 232, 33, 243, 164, 3, 106, 90, 158, 141, 143,
        113, 28, 124, 234, 41, 72, 251, 106, 141, 108, 200, 149, 242, 210, 93, 127,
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
        32, 187, 205, 3, 32, 25, 187, 27, 74, 206, 156, 19, 136, 68, 41, 214,
        201, 77, 162, 23, 43, 45, 115, 152, 200, 153, 189, 106, 49, 165, 225, 100,
        200, 139, 63, 247, 63, 2, 181, 173, 201, 67, 62, 87, 63, 167, 182, 212,
        9, 157, 216, 235, 107, 139, 195, 243, 166, 182, 3, 57, 21, 245, 129, 92,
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
        17, 249, 219, 235, 63, 155, 1, 207, 181, 192, 189, 118, 143, 1, 137, 216,
        14, 228, 220, 108, 85, 54, 74, 77, 131, 194, 82, 252, 197, 197, 194, 27,
        0, 107, 200, 85, 208, 167, 2, 24, 187, 220, 194, 159, 28, 160, 191, 65,
        81, 69, 225, 40, 117, 55, 199, 212, 205, 29, 118, 96, 110, 102, 8, 50,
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
        45, 21, 49, 72, 182, 16, 223, 78, 222, 11, 143, 221, 31, 87, 215, 181,
        223, 23, 98, 121, 117, 177, 76, 208, 220, 146, 66, 129, 85, 214, 200, 88,
        206, 110, 223, 57, 101, 111, 24, 34, 33, 8, 168, 152, 47, 89, 248, 132,
        83, 187, 115, 189, 46, 169, 31, 7, 91, 80, 251, 142, 216, 137, 76, 181,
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
        24, 38, 87, 16, 205, 199, 248, 141, 5, 233, 3, 99, 143, 102, 207, 170,
        194, 148, 174, 56, 66, 98, 23, 164, 242, 144, 23, 255, 212, 202, 100, 14,
        175, 116, 92, 157, 218, 107, 242, 46, 140, 69, 46, 234, 162, 110, 103, 5,
        167, 208, 195, 103, 86, 228, 67, 101, 236, 16, 4, 49, 196, 163, 99, 73,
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
