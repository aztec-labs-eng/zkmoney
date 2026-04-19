/**
 * App Attest constants for sender-discovery v2.
 * See PRIVACY_REFACTOR_PLAN_V2.md Appendix B.1 / B.2.
 */

import { createHash } from "node:crypto"

// ── Apple infrastructure ─────────────────────────────────────────────────────

/**
 * Apple App Attestation Root CA.
 * Source: https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem
 */
export const APPLE_APP_ATTEST_ROOT_CA_PEM = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnBkzsQKisCiundGa4x2dKY+s5FjznocarTky
TyBBLCjbMQR2E495QKPkyKFCAjEAp5+2oNRExhGrgSW5I/4K21TMerQp57WNOAu0
zy0rfCCTeRCFA+bzXMuBOYFEj9ey
-----END CERTIFICATE-----`

// OID inside the leaf cert that carries SHA256(authData || clientDataHash).
export const APPLE_CRED_CERT_EXTENSION_OID = "1.2.840.113635.100.8.2"

// ── Our App Identity ─────────────────────────────────────────────────────────

/**
 * Bundle identity. Must match the app submitted to the App Store; any drift
 * here makes every attestation fail the rpIdHash check in B.3.
 */
export const TEAM_ID = "YL5MS3Z639"
export const BUNDLE_ID = "xyz.obsidion.mobile"
export const APP_ID = `${TEAM_ID}.${BUNDLE_ID}`

/** SHA-256(APP_ID) as raw bytes. Used as the rpIdHash per Appendix B.1. */
export const RP_ID_HASH: Buffer = createHash("sha256").update(APP_ID).digest()

// ── AAGUIDs (raw 16-byte identifiers inside authData per B.2) ───────────────

/**
 * Production App Attest AAGUID: ASCII "appattest" (9 bytes) + 7 null bytes.
 */
export const AAGUID_PROD: Buffer = Buffer.concat([
  Buffer.from("appattest", "ascii"),
  Buffer.alloc(7, 0),
])

/**
 * Development (sandbox) App Attest AAGUID: ASCII "appattestdevelop" (exactly 16 bytes).
 */
export const AAGUID_DEV: Buffer = Buffer.from("appattestdevelop", "ascii")

// ── Environment tag stored in device_keys_v2.environment ────────────────────

export type AppAttestEnvironment = "prod" | "sandbox"

export const ENV_PROD: AppAttestEnvironment = "prod"
export const ENV_SANDBOX: AppAttestEnvironment = "sandbox"

/**
 * Which App Attest environment this deployment accepts. Each deployment accepts
 * exactly one environment (see §B.1 — do not allow both). Configure via
 * APP_ATTEST_ENV env var; default to "prod".
 */
export function getAcceptedEnvironment(): AppAttestEnvironment {
  const raw = process.env.APP_ATTEST_ENV
  if (raw === "sandbox") return ENV_SANDBOX
  return ENV_PROD
}

// ── App version floor (§4.5) ────────────────────────────────────────────────

/**
 * The canonical version-string regex used in both the header and the signed
 * preimage. Three decimal integers, no leading zeros (0 alone is fine).
 * See §C.0.
 */
export const VERSION_REGEX = /^(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$/

/**
 * Read MIN_APP_VERSION from env. On day one of v2 launch this should be set
 * to the launch version string (§4.5 governance). If unset, the floor is
 * "0.0.0" so all canonical versions pass — intended for dev only.
 */
export function getMinAppVersion(): string {
  return process.env.MIN_APP_VERSION ?? "0.0.0"
}

// ── Token / env binding inside signed preimages (§C.0) ──────────────────────

export type NetworkTag = "sandbox" | "testnet" | "mainnet"
export const NETWORK_SANDBOX: NetworkTag = "sandbox"
export const NETWORK_TESTNET: NetworkTag = "testnet"
export const NETWORK_MAINNET: NetworkTag = "mainnet"

export function isValidNetworkTag(value: string): value is NetworkTag {
  return value === "sandbox" || value === "testnet" || value === "mainnet"
}
