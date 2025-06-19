pub global GOOGLE_PUBLIC_KEY_LIMBS_LEN: u32 = 36;
pub global EMAIL_LEN: u32 = 64;
pub global E_LEN: u32 = 1;
// Note: keep in sync with JS
// TODO(security): if sub is too long, account is lost
pub global JWT_SUB_MAX_LEN: u32 = 64; // UUID is 36 chars but we add some buffer to be safe
// Note: keep in sync with JS
pub global JWT_NONCE_LEN: u32 = 64; // 32 bytes
// Add this with the other constants
pub global JWT_AUD_MAX_LEN: u32 = 128;
pub global JWT_ISS_MAX_LEN: u32 = 32;
comptime global JWT_PAYLOAD_JSON_MAX_LEN: u32 = 768;
pub global JWT_PAYLOAD_MAX_LEN: u32 = comptime { nodash::div_ceil(JWT_PAYLOAD_JSON_MAX_LEN, 3) * 4 };

pub global AUD_BYTES: [u8; JWT_AUD_MAX_LEN] = [
    // "obsidion-wallet.apps.googleusercontent.com"
    111, 98, 115, 105, 100, 105, 111, 110, 45, 119, 97, 108, 108, 101, 116, 46, 97, 112, 112, 115,
    46, 103, 111, 111, 103, 108, 101, 117, 115, 101, 114, 99, 111, 110, 116, 101, 110, 116, 46, 99,
    111, 109, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
];

pub global GOOGLE_ISS_BYTES: [u8; JWT_ISS_MAX_LEN] = [
    104, 116, 116, 112, 115, 58, 47, 47, 97, 99, 99, 111, 117, 110, 116, 115, 46, 103, 111, 111,
    103, 108, 101, 46, 99, 111, 109, 0, 0, 0, 0, 0,
];
pub global JWT_HEADER_MAX_LEN: u32 = 256;
