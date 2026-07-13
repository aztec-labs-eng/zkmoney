/**
 * Apple App Attest root CA P-384 public key coordinates.
 * Source: Apple App Attest root certificate (apple-appattest.com)
 * These are the uncompressed P-384 public key X and Y coordinates (48 bytes each).
 */
export const APPLE_ROOT_CA_P384_X = new Uint8Array([
  0x45, 0x31, 0xe1, 0x98, 0xb5, 0xb4, 0xec, 0x04, 0xda, 0x15, 0x02, 0x04, 0x57, 0x04, 0xed, 0x4f,
  0x87, 0x72, 0x72, 0xd7, 0x61, 0x35, 0xb2, 0x61, 0x16, 0xcf, 0xc8, 0x8b, 0x61, 0x5d, 0x0a, 0x00,
  0x07, 0x19, 0xba, 0x69, 0x85, 0x8d, 0xfe, 0x77, 0xca, 0xa3, 0xb8, 0x39, 0xe0, 0x20, 0xdd, 0xd6,
])

export const APPLE_ROOT_CA_P384_Y = new Uint8Array([
  0x56, 0x14, 0x14, 0x04, 0x70, 0x28, 0x31, 0xe4, 0x3f, 0x70, 0xb8, 0x8f, 0xd6, 0xc3, 0x94, 0xb6,
  0x08, 0xea, 0x2b, 0xd6, 0xae, 0x61, 0xe9, 0xf5, 0x98, 0xc1, 0x2f, 0x46, 0xaf, 0x52, 0x93, 0x72,
  0x66, 0xe5, 0x7f, 0x14, 0xeb, 0x61, 0xfe, 0xc5, 0x30, 0xf7, 0x14, 0x4f, 0x53, 0x81, 0x2e, 0x35,
])

/** Maximum length constants matching the Noir circuit */
export const CLIENT_DATA_MAX_LEN = 169
export const CLIENT_DATA_ASN1_HEADER_LEN = 3
export const CLIENT_DATA_CONTENT_LEN = 132
export const AUTH_DATA_MAX_LEN = 180
export const INTERMEDIATE_TBS_MAX_LEN = 500
export const CREDENTIAL_TBS_MAX_LEN = 1000

/** client_data layout offsets */
export const CLIENT_DATA_GRUMPKIN_PK_X_OFFSET = 3
export const CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET = 35
export const CLIENT_DATA_TPK_M_X_OFFSET = 67
export const CLIENT_DATA_TPK_M_Y_OFFSET = 99
export const CLIENT_DATA_VERSION_OFFSET = 131

/** Version byte for client_data metadata */
export const CLIENT_DATA_VERSION = 2

/** Domain separator for the sponsor_zk Schnorr signature */
export const SPONSOR_ZK_SELECTOR_SIGNATURE =
  "fee_entrypoint_sponsor_zk([Field;115],[Field;458],Field,Field,Field,Field,[Field;4],u64,u16)"

/** v4 FPC variant (500-field proof, raw u8 signature) — selected by canonical generation. */
export const SPONSOR_ZK_SELECTOR_SIGNATURE_V4 =
  "fee_entrypoint_sponsor_zk([Field;115],[Field;500],Field,Field,Field,Field,[u8;64],u64,u16)"

/**
 * Max sponsor-zk fee transactions per UTC day. Mirrors the on-chain
 * `MAX_DAILY_TX` in `packages/contracts/contracts/libs/fpc/src/lib.nr`, which
 * the FPC enforces in-circuit (`tx_index < MAX_DAILY_TX`). This client guard
 * must equal that value — changing it requires an FPC redeploy.
 */
export const MAX_DAILY_SPONSOR_ZK_TX = 100
