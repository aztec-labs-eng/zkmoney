/// Constants for Apple App Attest certificate chain verification.
/// Vendored from zkpassport/circuits facematch constants.

pub global CLIENT_DATA_HASH_LEN: u32 = 32;
pub global AUTH_DATA_MAX_LEN: u32 = 180;
pub global CREDENTIAL_TBS_MAX_LEN: u32 = 1000;
pub global INTERMEDIATE_TBS_MAX_LEN: u32 = 500;
pub global CLIENT_DATA_MAX_LEN: u32 = 169;

pub global APP_ATTEST_ENV_DEVELOPMENT: u8 = 0x00;
pub global APP_ATTEST_ENV_PRODUCTION: u8 = 0x01;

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
