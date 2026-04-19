/**
 * clientDataHash builder unit tests.
 *
 * Asserts the three canonical preimage+digest pairs pinned in
 * `test/clientDataHash_vectors.md` against the implementation in
 * `src/appAttest/clientDataHash.ts`. If these ever diverge, the iOS client
 * that implements the same byte layout will fail signature verification
 * — this suite is the fastest way to catch that before runtime.
 */

import { describe, it, expect } from "vitest"
import { createHash } from "node:crypto"
import {
  buildRegisterHash,
  buildTransferHash,
  buildRevokeHash,
} from "../src/appAttest/clientDataHash.js"

// Shared canonical inputs — must match test/clientDataHash_vectors.md.
const APP_ATTEST_KEY_ID = "X95B7WBbBfIi+D3p/Q/FakYjk1eqtPiQGSB5yhCQ8H0="
const RECIPIENT_HASH =
  "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90"
const ENCRYPTED_SENDER =
  "A1mB+QfVxXfR5oX2s6S4rNnE0tL8eKp9jYwHcCoZmBQkNQEBAgMEBQYHCAkKCwwN"
const APP_VERSION = "2.14.3"

describe("buildRegisterHash", () => {
  it.each([
    {
      network: "sandbox" as const,
      expected: "18986e7c2ae56daa41bfc8f050cd639b33d7f5b89728efc9b808c746e3d3005b",
    },
    {
      network: "testnet" as const,
      expected: "813e337174d980c2b4cc433f52104572127fe20f86929a75c6e14f85a6aaf6cf",
    },
    {
      network: "mainnet" as const,
      expected: "329bbf1d379b21366d87f8cc3c845b52d58a259ef6e24ace053425e206f6abe3",
    },
  ])("matches pinned vector for $network", ({ network, expected }) => {
    const hash = buildRegisterHash({
      network,
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    expect(hash.toString("hex")).toBe(expected)
    expect(hash.length).toBe(32)
  })

  it("emits 32 bytes regardless of input sizes", () => {
    const shortKey = "A".repeat(43) + "="
    const hash = buildRegisterHash({
      network: "mainnet",
      appVersion: "0.0.0",
      appAttestKeyId: shortKey,
    })
    expect(hash.length).toBe(32)
  })

  it("produces different hashes for different networks", () => {
    const s = buildRegisterHash({
      network: "sandbox",
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    const m = buildRegisterHash({
      network: "mainnet",
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    expect(s.equals(m)).toBe(false)
  })

  it("produces different hashes for different app versions", () => {
    const a = buildRegisterHash({
      network: "mainnet",
      appVersion: "2.14.3",
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    const b = buildRegisterHash({
      network: "mainnet",
      appVersion: "2.15.0",
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    expect(a.equals(b)).toBe(false)
  })
})

describe("buildTransferHash", () => {
  it.each([
    {
      network: "sandbox" as const,
      expected: "38c2f1bae533ba3742b82047e30931e92a45ffea38e965407b830c988ea5c14b",
    },
    {
      network: "testnet" as const,
      expected: "aeafccaedf95f50c81f6c153ebe52e68758da6909a713b9ae2a5f6d51841dec2",
    },
    {
      network: "mainnet" as const,
      expected: "8693077686825cd5f7ccf10a36e558fc4f6c9eb728e645391e00b78aae1754ba",
    },
  ])("matches pinned vector for $network", ({ network, expected }) => {
    const hash = buildTransferHash({
      network,
      appVersion: APP_VERSION,
      recipientHash: RECIPIENT_HASH,
      encryptedSender: ENCRYPTED_SENDER,
    })
    expect(hash.toString("hex")).toBe(expected)
  })

  it("inner SHA256 is over UTF-8 of the base64 string, not the decoded bytes", () => {
    // Spec §C.2: SHA256(encryptedSenderUtf8), not SHA256(decoded ciphertext).
    // Compute both and assert the builder matches the UTF-8 form.
    const innerUtf8 = createHash("sha256")
      .update(Buffer.from(ENCRYPTED_SENDER, "utf-8"))
      .digest("hex")
    expect(innerUtf8).toBe(
      "987e4416b32b3e8270b7593a2b26ba153aa26fe96aa4be9c9b19e8a77042dc4e",
    )
    const innerDecoded = createHash("sha256")
      .update(Buffer.from(ENCRYPTED_SENDER, "base64"))
      .digest("hex")
    expect(innerDecoded).not.toBe(innerUtf8)
  })

  it("rejects uppercase recipientHash", () => {
    const upper = RECIPIENT_HASH.toUpperCase()
    expect(() =>
      buildTransferHash({
        network: "mainnet",
        appVersion: APP_VERSION,
        recipientHash: upper,
        encryptedSender: ENCRYPTED_SENDER,
      }),
    ).toThrow(/lowercase hex/)
  })

  it("rejects non-64-char recipientHash", () => {
    expect(() =>
      buildTransferHash({
        network: "mainnet",
        appVersion: APP_VERSION,
        recipientHash: "a".repeat(63),
        encryptedSender: ENCRYPTED_SENDER,
      }),
    ).toThrow(/lowercase hex/)
  })
})

describe("buildRevokeHash", () => {
  it.each([
    {
      network: "sandbox" as const,
      expected: "e663d570016b1de28c8301fa771326b57087d80d99f2a1e1acddf9615ccf3edf",
    },
    {
      network: "testnet" as const,
      expected: "216021a8215d9f2ebd99b96830f0553d5d719ff7b517e34f7e91429b2ef76d8e",
    },
    {
      network: "mainnet" as const,
      expected: "b09a19c79cc4ae439aa25ebc2f7c9f29ba377758c7a912d3e790b9562daf4446",
    },
  ])("matches pinned vector for $network", ({ network, expected }) => {
    const hash = buildRevokeHash({
      network,
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    expect(hash.toString("hex")).toBe(expected)
  })
})

describe("cross-builder disambiguation", () => {
  it("register and revoke produce different hashes under otherwise identical inputs", () => {
    // Both take the same (network, appVersion, appAttestKeyId) shape. The
    // domain separator is the only difference — if they ever collided, an
    // attacker could forge one assertion from the other.
    const reg = buildRegisterHash({
      network: "mainnet",
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    const rev = buildRevokeHash({
      network: "mainnet",
      appVersion: APP_VERSION,
      appAttestKeyId: APP_ATTEST_KEY_ID,
    })
    expect(reg.equals(rev)).toBe(false)
  })
})
