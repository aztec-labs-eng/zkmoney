/// Constants for Apple App Attest certificate chain verification.
/// Vendored from zkpassport/circuits facematch constants.

pub global CLIENT_DATA_HASH_LEN: u32 = 32;
pub global AUTH_DATA_MAX_LEN: u32 = 180;
pub global CREDENTIAL_TBS_MAX_LEN: u32 = 1000;
pub global INTERMEDIATE_TBS_MAX_LEN: u32 = 500;
pub global CLIENT_DATA_MAX_LEN: u32 = 169;

pub global APP_ATTEST_ENV_DEVELOPMENT: u8 = 0x00;
pub global APP_ATTEST_ENV_PRODUCTION: u8 = 0x01;

/// SHA-256("YL5MS3Z639.xyz.obsidion.mobile") - Obsidion Team ID + Bundle ID.
pub global OBSIDION_RP_ID_HASH: [u8; 32] = [
    0xd5, 0xec, 0x42, 0x73, 0x6f, 0xc2, 0xfa, 0x49, 0xa4, 0xdf, 0x52, 0xb7, 0xa6, 0xc1, 0x56, 0x5c,
    0x41, 0x0a, 0x72, 0xaf, 0xac, 0x22, 0xdd, 0xd4, 0x46, 0x33, 0x44, 0x7b, 0x94, 0x28, 0xaf, 0x77,
];

/// client_data v2 is an ASN.1 DER SEQUENCE with long-form length:
/// 0x30 0x81 0x84 || grumpkin_pk_x || grumpkin_pk_y || tpk_m_x || tpk_m_y || version_u32.
pub global CLIENT_DATA_ASN1_HEADER_LEN: u32 = 3;
pub global CLIENT_DATA_CONTENT_LEN: u8 = 132;
pub global CLIENT_DATA_VERSION: u8 = 2;
/// Offset of grumpkin_pk_x in client_data (after ASN.1 header).
pub global CLIENT_DATA_GRUMPKIN_PK_X_OFFSET: u32 = 3;
/// Offset of grumpkin_pk_y in client_data (after ASN.1 header + 32 bytes).
pub global CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET: u32 = 35;
/// Offset of tpk_m_x in client_data.
pub global CLIENT_DATA_TPK_M_X_OFFSET: u32 = 67;
/// Offset of tpk_m_y in client_data.
pub global CLIENT_DATA_TPK_M_Y_OFFSET: u32 = 99;
/// Offset of the v2 u32 version field.
pub global CLIENT_DATA_VERSION_OFFSET: u32 = 131;
