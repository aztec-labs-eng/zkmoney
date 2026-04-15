/// Constants for Apple App Attest certificate chain verification.
/// Vendored from zkpassport/circuits facematch constants.

pub global CLIENT_DATA_HASH_LEN: u32 = 32;
pub global AUTH_DATA_MAX_LEN: u32 = 180;
pub global CREDENTIAL_TBS_MAX_LEN: u32 = 1000;
pub global INTERMEDIATE_TBS_MAX_LEN: u32 = 500;
pub global CLIENT_DATA_MAX_LEN: u32 = 169;

pub global APP_ATTEST_ENV_DEVELOPMENT: u8 = 0x00;
pub global APP_ATTEST_ENV_PRODUCTION: u8 = 0x01;

/// ASN.1 SEQUENCE header size for client_data (tag + 1-byte length).
pub global CLIENT_DATA_ASN1_HEADER_LEN: u32 = 2;
/// Offset of grumpkin_pk_x in client_data (after ASN.1 header).
pub global CLIENT_DATA_GRUMPKIN_PK_X_OFFSET: u32 = 2;
/// Offset of grumpkin_pk_y in client_data (after ASN.1 header + 32 bytes).
pub global CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET: u32 = 34;
