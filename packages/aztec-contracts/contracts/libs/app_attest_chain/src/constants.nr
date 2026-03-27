/// Constants for Apple App Attest certificate chain verification.
/// Vendored from zkpassport/circuits facematch constants.

pub global CLIENT_DATA_HASH_LEN: u32 = 32;
pub global AUTH_DATA_MAX_LEN: u32 = 180;
pub global CREDENTIAL_TBS_MAX_LEN: u32 = 1000;
pub global INTERMEDIATE_TBS_MAX_LEN: u32 = 500;
pub global CLIENT_DATA_MAX_LEN: u32 = 169;

pub global APP_ATTEST_ENV_DEVELOPMENT: u8 = 0x00;
pub global APP_ATTEST_ENV_PRODUCTION: u8 = 0x01;

/// Domain separator for Poseidon2-based Grumpkin key derivation from P-256 private key.
pub global KEY_DERIVATION_DOMAIN_SEP: u32 = 0x41505041; // "APPA" in ASCII
