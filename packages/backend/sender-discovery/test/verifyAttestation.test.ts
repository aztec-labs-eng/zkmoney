/**
 * Unit tests for `verifyAttestation` (§B.3) failure paths.
 *
 * Covers every `AttestationFailureReason` that we can exercise without a
 * real App Attest attestation blob or a forged cert chain:
 *
 *   - bad_attestation_cbor
 *   - bad_fmt
 *   - auth_data_too_short
 *   - rp_id_mismatch
 *   - sign_count_nonzero
 *   - aaguid_unknown
 *   - aaguid_wrong_environment
 *   - credential_id_mismatch
 *   - missing_cert_chain
 *
 * The remaining reasons (`cert_chain_invalid`, `bad_nonce_extension`,
 * `nonce_mismatch`, `bad_leaf_public_key`, `credential_public_key_mismatch`)
 * all sit downstream of a valid-looking cert chain, which is a
 * multi-hundred-line forge harness or a captured iOS attestation blob.
 * Those are tracked as TODO — see `describe.skip` at the bottom.
 */

import { describe, it, expect } from "vitest"
import { createHash, randomBytes } from "node:crypto"
import { encode as cborEncode } from "cbor-x"
import { verifyAttestation } from "../src/appAttest/verifyAttestation.js"
import {
  AAGUID_DEV,
  AAGUID_PROD,
  ENV_PROD,
  ENV_SANDBOX,
  RP_ID_HASH,
} from "../src/appAttest/constants.js"

// ── Helpers ─────────────────────────────────────────────────────────────────

interface BuildAuthDataOpts {
  rpIdHash?: Buffer
  signCount?: number
  aaguid?: Buffer
  credentialId?: Buffer
  /** Tail bytes (would be COSE_Key in a real authData). Included verbatim. */
  credentialPublicKey?: Buffer
  /** Clip to this length after assembly. For testing auth_data_too_short. */
  truncateTo?: number
}

function buildAuthData(opts: BuildAuthDataOpts = {}): Buffer {
  const rpIdHash = opts.rpIdHash ?? RP_ID_HASH
  const signCount = opts.signCount ?? 0
  const aaguid = opts.aaguid ?? AAGUID_PROD
  // credentialId in App Attest is SHA-256 of the attested public key = 32 bytes.
  const credentialId = opts.credentialId ?? randomBytes(32)
  const credPubKey = opts.credentialPublicKey ?? Buffer.alloc(0)

  const length = 32 + 1 + 4 + 16 + 2 + credentialId.length + credPubKey.length
  const buf = Buffer.alloc(length)
  let off = 0
  rpIdHash.copy(buf, off, 0, 32)
  off += 32
  buf[off] = 0x00 // flags
  off += 1
  buf.writeUInt32BE(signCount, off)
  off += 4
  aaguid.copy(buf, off, 0, 16)
  off += 16
  buf.writeUInt16BE(credentialId.length, off)
  off += 2
  credentialId.copy(buf, off)
  off += credentialId.length
  credPubKey.copy(buf, off)

  return opts.truncateTo !== undefined ? buf.subarray(0, opts.truncateTo) : buf
}

function buildAttestationCbor(opts: {
  fmt?: string
  authData?: Buffer
  x5c?: Buffer[]
}): string {
  const blob = cborEncode({
    fmt: opts.fmt ?? "apple-appattest",
    attStmt:
      opts.x5c !== undefined
        ? { x5c: opts.x5c.map((c) => new Uint8Array(c)) }
        : { x5c: [new Uint8Array([0x30, 0x01, 0x00]), new Uint8Array([0x30, 0x01, 0x00])] },
    authData: new Uint8Array(opts.authData ?? buildAuthData()),
  })
  return Buffer.from(blob).toString("base64")
}

// Any non-null 32-byte clientDataHash — shape doesn't matter for failure-path
// tests that don't reach the nonce step.
const CLIENT_DATA_HASH = createHash("sha256").update("any").digest()

// The canonical keyId that matches the credentialId we default-inject.
// For credential_id_mismatch tests we force both sides to disagree.
function keyIdFromCredentialId(credentialId: Buffer): string {
  return credentialId.toString("base64")
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe("verifyAttestation — CBOR / shape failures", () => {
  it("rejects non-base64 input", () => {
    const r = verifyAttestation("!!!", CLIENT_DATA_HASH, keyIdFromCredentialId(randomBytes(32)), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "bad_attestation_cbor" })
  })

  it("rejects CBOR that isn't a map", () => {
    const cbor = cborEncode(42)
    const r = verifyAttestation(
      Buffer.from(cbor).toString("base64"),
      CLIENT_DATA_HASH,
      keyIdFromCredentialId(randomBytes(32)),
      { acceptedEnvironment: ENV_PROD },
    )
    expect(r).toMatchObject({ valid: false, reason: "bad_attestation_cbor" })
  })

  it("rejects wrong fmt", () => {
    const blob = buildAttestationCbor({ fmt: "some-other-fmt" })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(randomBytes(32)), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "bad_fmt" })
  })

  it("rejects missing x5c (caught at CBOR shape-validation)", () => {
    // The `isAttestationObject` type guard requires `attStmt.x5c` to be
    // present, so a totally missing x5c surfaces as `bad_attestation_cbor`
    // rather than the length-specific `missing_cert_chain`. Either is an
    // acceptable rejection; this test documents which path actually fires.
    const cbor = cborEncode({
      fmt: "apple-appattest",
      attStmt: {}, // no x5c field at all
      authData: new Uint8Array(buildAuthData()),
    })
    const r = verifyAttestation(
      Buffer.from(cbor).toString("base64"),
      CLIENT_DATA_HASH,
      keyIdFromCredentialId(randomBytes(32)),
      { acceptedEnvironment: ENV_PROD },
    )
    expect(r).toMatchObject({ valid: false, reason: "bad_attestation_cbor" })
  })

  it("rejects fewer than 2 certs in x5c", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId }),
      x5c: [Buffer.from([0x30, 0x01, 0x00])], // just one
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "missing_cert_chain" })
  })
})

describe("verifyAttestation — authData parsing failures", () => {
  it("rejects authData shorter than the minimum 55 bytes", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId, truncateTo: 50 }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "auth_data_too_short" })
  })

  it("rejects authData where credentialIdLength overruns the buffer", () => {
    const credentialId = randomBytes(32)
    // Assemble normally, then truncate mid-credentialId.
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId, truncateTo: 55 + 10 }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "auth_data_too_short" })
  })
})

describe("verifyAttestation — semantic authData failures", () => {
  it("rejects wrong rpIdHash", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({
        rpIdHash: Buffer.alloc(32, 0xff),
        credentialId,
      }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "rp_id_mismatch" })
  })

  it("rejects non-zero signCount at attestation time", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId, signCount: 5 }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "sign_count_nonzero" })
  })

  it("rejects unknown aaguid", () => {
    const credentialId = randomBytes(32)
    const badAaguid = Buffer.alloc(16, 0x41) // 16 bytes of 'A'
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId, aaguid: badAaguid }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "aaguid_unknown" })
  })

  it("rejects dev aaguid on a prod-environment deployment", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId, aaguid: AAGUID_DEV }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "aaguid_wrong_environment" })
  })

  it("rejects prod aaguid on a sandbox-environment deployment", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId, aaguid: AAGUID_PROD }),
    })
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, keyIdFromCredentialId(credentialId), {
      acceptedEnvironment: ENV_SANDBOX,
    })
    expect(r).toMatchObject({ valid: false, reason: "aaguid_wrong_environment" })
  })

  it("rejects credentialId ≠ Base64Decode(appAttestKeyId)", () => {
    const credentialIdInAuthData = randomBytes(32)
    const claimedKeyIdBytes = randomBytes(32) // different
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId: credentialIdInAuthData }),
    })
    const r = verifyAttestation(
      blob,
      CLIENT_DATA_HASH,
      keyIdFromCredentialId(claimedKeyIdBytes),
      { acceptedEnvironment: ENV_PROD },
    )
    expect(r).toMatchObject({ valid: false, reason: "credential_id_mismatch" })
  })

  it("rejects malformed appAttestKeyId that base64-decodes to wrong length", () => {
    const credentialId = randomBytes(32)
    const blob = buildAttestationCbor({
      authData: buildAuthData({ credentialId }),
    })
    // Valid base64 but decodes to only 3 bytes — won't equal the 32-byte
    // credentialId.
    const r = verifyAttestation(blob, CLIENT_DATA_HASH, "YWFh", {
      acceptedEnvironment: ENV_PROD,
    })
    expect(r).toMatchObject({ valid: false, reason: "credential_id_mismatch" })
  })
})

describe.skip("verifyAttestation — cert-chain-dependent paths (need real fixture or forge harness)", () => {
  // Covers:
  //   - cert_chain_invalid
  //   - bad_nonce_extension
  //   - nonce_mismatch
  //   - bad_leaf_public_key
  //   - credential_public_key_mismatch
  //
  // To exercise these offline we'd need one of:
  //   (a) a real attestation blob captured from a dev iOS device, hex-dumped
  //       into test/fixtures/ and loaded here; or
  //   (b) a self-signed test-root harness that builds a full cert chain with
  //       the right OID extension.
  //
  // Both are straightforward but take a separate milestone. Tracked.
  it.todo("cert_chain_invalid — leaf not signed by intermediate")
  it.todo("bad_nonce_extension — leaf missing OID 1.2.840.113635.100.8.2")
  it.todo("nonce_mismatch — extension OCTET differs from SHA256(authData || clientDataHash)")
  it.todo("bad_leaf_public_key — leaf subjectPublicKey isn't 65-byte uncompressed P-256")
  it.todo("credential_public_key_mismatch — COSE_Key in authData disagrees with leaf pubkey")
})
