import { beforeAll, describe, expect, it } from "vitest"
import { createHash } from "node:crypto"

import { AppAttestVerifier, type AttestKeyStore } from "../src/gating/AppAttestVerifier.js"
import {
  TEST_AAGUID,
  TEST_APP_ID,
  generateAssertion,
  generateAttestation,
  getTestRootCaPem,
} from "./fixtures/generateAttestFixture.js"

// The account-service attest challenge — keyed by keyId (mirrors the U3 route).
const ATTEST_PREIMAGE = (keyId: string) => `OBSIDION_ACCT_AUTH_V1:ATTEST:${keyId}`

/** Minimal read-only key store backing the verifier (no Postgres needed). */
function lookup(keyId: string, publicKey: string, counter = 0): AttestKeyStore {
  return {
    getByKeyId: async (k) => (k === keyId ? { publicKey, counter, createdAt: 0 } : undefined),
  }
}

describe("AppAttestVerifier — attestation", () => {
  let rootCaPem: string
  beforeAll(async () => {
    rootCaPem = await getTestRootCaPem()
  })

  it("verifies a synthetic attestation and returns the credential public key", async () => {
    const v = new AppAttestVerifier(false, null, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const { attestation, keyId, publicKey, clientDataHash } = await generateAttestation(ATTEST_PREIMAGE)
    const result = await v.verifyAttestation(attestation, clientDataHash, keyId)
    expect(result).not.toBeNull()
    expect(result!.publicKey).toBe(publicKey)
  })

  it("rejects an attestation whose chain doesn't reach the configured root", async () => {
    // Default verifier uses the real Apple root; the fixture chain is signed by
    // the test root, so the intermediate→root verification fails.
    const v = new AppAttestVerifier(false, null, { appId: TEST_APP_ID })
    const { attestation, keyId, clientDataHash } = await generateAttestation(ATTEST_PREIMAGE)
    expect(await v.verifyAttestation(attestation, clientDataHash, keyId)).toBeNull()
  })

  it("rejects an attestation when clientDataHash doesn't match the cert nonce", async () => {
    const v = new AppAttestVerifier(false, null, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const { attestation, keyId } = await generateAttestation(ATTEST_PREIMAGE)
    const wrong = createHash("sha256").update("not-the-challenge").digest()
    expect(await v.verifyAttestation(attestation, wrong, keyId)).toBeNull()
  })

  it("rejects an attestation when keyId != SHA256(pubkey)", async () => {
    const v = new AppAttestVerifier(false, null, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const { attestation, clientDataHash } = await generateAttestation(ATTEST_PREIMAGE)
    expect(await v.verifyAttestation(attestation, clientDataHash, "not-the-key-id")).toBeNull()
  })

  it("rejects a development-environment attestation under the production AAGUID", async () => {
    // No aaguid opt → the verifier expects the production AAGUID; the fixture
    // emits the development AAGUID, so a production-config verifier must reject it.
    const v = new AppAttestVerifier(false, null, { rootCaPem, appId: TEST_APP_ID })
    const { attestation, keyId, clientDataHash } = await generateAttestation(ATTEST_PREIMAGE)
    expect(await v.verifyAttestation(attestation, clientDataHash, keyId)).toBeNull()
  })

  it("rejects an attestation whose credential cert is expired", async () => {
    const v = new AppAttestVerifier(false, null, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const { attestation, keyId, clientDataHash } = await generateAttestation(ATTEST_PREIMAGE, {
      credentialNotAfter: new Date("2025-07-01"),
    })
    expect(await v.verifyAttestation(attestation, clientDataHash, keyId)).toBeNull()
  })

  it("rejects a clientDataHash that is not a 32-byte digest", async () => {
    const v = new AppAttestVerifier(false, null, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const { attestation, keyId } = await generateAttestation(ATTEST_PREIMAGE)
    expect(await v.verifyAttestation(attestation, Buffer.alloc(16), keyId)).toBeNull()
  })
})

describe("AppAttestVerifier — assertion", () => {
  let rootCaPem: string
  let keyId: string
  let publicKey: string
  // Stands in for any per-endpoint preimage digest the gate would pass.
  const cdh = createHash("sha256").update("OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:op").digest()

  beforeAll(async () => {
    rootCaPem = await getTestRootCaPem()
    const att = await generateAttestation(ATTEST_PREIMAGE)
    keyId = att.keyId
    publicKey = att.publicKey
  })

  it("verifies a valid assertion and returns its signCount without advancing the counter", async () => {
    const store = lookup(keyId, publicKey, 0)
    const v = new AppAttestVerifier(false, store, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const assertion = await generateAssertion(cdh, 7)
    const { signCount } = await v.verifyAssertion(keyId, assertion, cdh)
    expect(signCount).toBe(7)
    // The verifier returns the count; the gate's CAS advances it, not the verifier.
    expect((await store.getByKeyId(keyId))!.counter).toBe(0)
  })

  it("throws on a bad signature (assertion signed over a different challenge)", async () => {
    const store = lookup(keyId, publicKey, 0)
    const v = new AppAttestVerifier(false, store, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const wrongCdh = createHash("sha256").update("a-different-op").digest()
    const assertion = await generateAssertion(wrongCdh, 3)
    await expect(v.verifyAssertion(keyId, assertion, cdh)).rejects.toThrow(/signature verification failed/)
  })

  it("accepts a high-s assertion signature (real Secure Enclave compatibility)", async () => {
    const store = lookup(keyId, publicKey, 0)
    const v = new AppAttestVerifier(false, store, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const assertion = await generateAssertion(cdh, 5, TEST_APP_ID, true)
    const { signCount } = await v.verifyAssertion(keyId, assertion, cdh)
    expect(signCount).toBe(5)
  })

  it("throws for an unknown keyId", async () => {
    const store = lookup(keyId, publicKey, 0)
    const v = new AppAttestVerifier(false, store, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const assertion = await generateAssertion(cdh, 2)
    await expect(v.verifyAssertion("unknown-key", assertion, cdh)).rejects.toThrow(/unknown keyId/)
  })

  it("throws on an rpIdHash mismatch (assertion built for a different app id)", async () => {
    const store = lookup(keyId, publicKey, 0)
    const v = new AppAttestVerifier(false, store, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const assertion = await generateAssertion(cdh, 4, "some.other.app")
    await expect(v.verifyAssertion(keyId, assertion, cdh)).rejects.toThrow(/rpIdHash/)
  })

  it("throws on a clientDataHash that is not a 32-byte digest", async () => {
    const store = lookup(keyId, publicKey, 0)
    const v = new AppAttestVerifier(false, store, { rootCaPem, appId: TEST_APP_ID, aaguid: TEST_AAGUID })
    const assertion = await generateAssertion(cdh, 2)
    await expect(v.verifyAssertion(keyId, assertion, Buffer.alloc(16))).rejects.toThrow(/32-byte/)
  })
})
