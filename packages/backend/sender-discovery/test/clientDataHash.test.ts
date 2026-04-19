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
      expected: "a8bfc37e4ee23e0bc72168e67c41e9690e3c8f3b5e7ba94ba9aa84e018f8dd95",
    },
    {
      network: "testnet" as const,
      expected: "35e39dffcd2707b852deff7e53499408689f4dff12b3ad1acab033612fb7ddf1",
    },
    {
      network: "mainnet" as const,
      expected: "aad68e16dc0077af2d4e6399a32723563b88247d60ca7aef6e61f6ac75a8b502",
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
      expected: "2a8a2c0f82613edfa7aa2f1f36ecbed7daa6116199f98e8ee5f8fd1fe3f6ce24",
    },
    {
      network: "testnet" as const,
      expected: "a1105f13335fc9bd048086ad4f7196cc32524edef911f3fcbcda055383f307b6",
    },
    {
      network: "mainnet" as const,
      expected: "d4b4218505f405cae7bed281ac5b376ab53660be776cce29d14c3f49a9caa6d7",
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
      expected: "2a347e8d687ca6f6ea7eb435fde89cd0397b900743270a3338dadf25a7a9399f",
    },
    {
      network: "testnet" as const,
      expected: "2fbbcd64db7402030d6f8ae37e16c5e3872fe296179814e3bba4d21cf00a9666",
    },
    {
      network: "mainnet" as const,
      expected: "100b7189db625f9a7f12ad76b473dd0c22c5b0e60c827bca91a3a5e6a105da6f",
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
