/// Android Key Attestation constants.
/// OID and tag layout vendored from zkpassport/circuits facematch/android/constants.

/// OID 1.3.6.1.4.1.11129.2.1.17 (Android Key Attestation extension), DER tag + length + value.
pub global OID_ANDROID_KEY_ATTESTATION: [u8; 12] =
    [0x06, 0x0A, 0x2B, 0x06, 0x01, 0x04, 0x01, 0xD6, 0x79, 0x02, 0x01, 0x11];

/// KeyMint KeyOrigin values (KeyDescription tag 702).
pub global ANDROID_KEY_ORIGIN_GENERATED: u8 = 0;
pub global ANDROID_KEY_ORIGIN_DERIVED: u8 = 1;
pub global ANDROID_KEY_ORIGIN_IMPORTED: u8 = 2;
pub global ANDROID_KEY_ORIGIN_UNKNOWN: u8 = 3;
pub global ANDROID_KEY_ORIGIN_SECURELY_IMPORTED: u8 = 4;

/// Max supported attestationApplicationId package-name length.
pub global ANDROID_APP_ID_MAX_LEN: u32 = 32;

/// "xyz.obsidion.mobile" (Android applicationId), zero-padded to ANDROID_APP_ID_MAX_LEN.
pub global OBSIDION_ANDROID_APP_ID_LEN: u32 = 19;
pub global OBSIDION_ANDROID_APP_ID: [u8; 32] = [
    0x78, 0x79, 0x7a, 0x2e, 0x6f, 0x62, 0x73, 0x69, 0x64, 0x69, 0x6f, 0x6e, 0x2e, 0x6d, 0x6f, 0x62,
    0x69, 0x6c, 0x65, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
];

/// TBS bounds for the Android chain (same bounds zkpassport uses for real
/// Google chains). The credential TBS carries the key attestation extension,
/// so it gets the larger bound.
pub global ANDROID_INTERMEDIATE_TBS_MAX_LEN: u32 = 500;
pub global ANDROID_CREDENTIAL_TBS_MAX_LEN: u32 = 1000;

/// Google Key Attestation root is RSA-4096 (e = 65537).
pub global ANDROID_ROOT_KEY_BYTES: u32 = 512;
