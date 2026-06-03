/**
 * Address-registration signing — mobile side parity test.
 *
 * The CROSS_SUITE_VECTOR is duplicated verbatim from the gateway test
 * (`packages/backend/ens-gateway/test/unit/registerAddress.test.ts`). Asserting
 * the same `messageHashHex` here proves the mobile signer (foundation-fork
 * sha256) and the gateway verifier (`@noble/hashes` sha256) build a
 * byte-identical message from identical inputs — so a mobile-produced signature
 * recovers the spending pubkey the gateway expects. If the schema changes,
 * regenerate and update BOTH files.
 */

import { describe, it, expect, vi } from "vitest"
import { secp256k1 } from "@noble/curves/secp256k1"
import { bytesToHex } from "@noble/hashes/utils"

// The mobile `@aztec/foundation` fork's `Fr` imports `@aztec/bb.js` (the JSI
// bb-rn fork) at module load, which transitively drags react-native internals
// that don't parse in the Node test env. The native bits (`Fr.sqrt`,
// `randomBytes`) are never on the signing path — sha256 is pure hash.js — so we
// stub bb.js to let the fork's pure-JS crypto load. Mirrors the bb.js stub used
// by the l1-bridge mobile-parity gate (Unit 2).
vi.mock("@aztec/bb.js", () => ({
  BarretenbergNative: class {
    static async initSingleton(): Promise<never> {
      throw new Error("[test] native bb.js must not be on the signing path")
    }
  },
  randomBytes: () => {
    throw new Error("[test] randomBytes must not be on the signing path")
  },
}))

import {
  ADDRESS_REGISTRATION_DOMAIN,
  computeAddressRegistrationMessageHash,
  serializeAddressRegistrationPreimage,
  signAddressRegistration,
  type AddressRegistrationMessage,
} from "@/utils/addressRegistrationAuth"

// ── Cross-suite vector (keep in lockstep with the gateway test) ──────────────────

const CROSS_SUITE_VECTOR = {
  message: {
    tag: "alice",
    addressNonce: 1n,
    depositAddress: "0x30B921732AD05845B9fbaD50972ecc67a4D963e0", // mixed-case on purpose
    rollupId: "1",
    timestamp: 1717200000,
  } satisfies AddressRegistrationMessage,
  preimage:
    "OBSIDION_STEALTH_ADDR_REGISTER:alice10x30b921732ad05845b9fbad50972ecc67a4d963e011717200000",
  messageHashHex: "0x2b063cf8407fd962a43c1eff495ac324b1e8717e1d6bf3e861fa85922a324749",
  privateKeyHex: "0x0000000000000000000000000000000000000000000000000000000000000007",
  spendingPublicKey: "0x025cbdf0646e5db4eaa398f365f2ea7a0e3d419b7e0330e39ce92bddedcac4f9bc",
}

const PRIV = BigInt(CROSS_SUITE_VECTOR.privateKeyHex)
const PUB = CROSS_SUITE_VECTOR.spendingPublicKey

/** Recover the compressed pubkey from a 65-byte r||s||v hex signature. */
function recoverPub(signature: string, messageHash: Uint8Array): string {
  const hex = signature.slice(2)
  const r = BigInt(`0x${hex.slice(0, 64)}`)
  const s = BigInt(`0x${hex.slice(64, 128)}`)
  const v = parseInt(hex.slice(128, 130), 16)
  const sig = new secp256k1.Signature(r, s).addRecoveryBit(v)
  return `0x${sig.recoverPublicKey(messageHash).toHex(true)}`
}

describe("mobile address-registration signing parity", () => {
  it("uses the address-registration domain (distinct from ENS)", () => {
    expect(ADDRESS_REGISTRATION_DOMAIN).toBe("OBSIDION_STEALTH_ADDR_REGISTER:")
  })

  it("builds the same preimage + message hash as the gateway (cross-suite)", () => {
    expect(serializeAddressRegistrationPreimage(CROSS_SUITE_VECTOR.message)).toBe(
      CROSS_SUITE_VECTOR.preimage,
    )
    const hash = computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message)
    expect(`0x${bytesToHex(hash)}`).toBe(CROSS_SUITE_VECTOR.messageHashHex)
  })

  it("signs so the gateway recovers the matching spending pubkey", () => {
    const sig = signAddressRegistration(PRIV, CROSS_SUITE_VECTOR.message, PUB)
    expect(sig.length).toBe(2 + 130) // 0x + 65 bytes
    const hash = computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message)
    expect(recoverPub(sig, hash).toLowerCase()).toBe(PUB.toLowerCase())
  })

  it("lowercases depositAddress so mixed-case input still verifies", () => {
    const mixed = signAddressRegistration(PRIV, CROSS_SUITE_VECTOR.message, PUB)
    const lower = signAddressRegistration(
      PRIV,
      { ...CROSS_SUITE_VECTOR.message, depositAddress: CROSS_SUITE_VECTOR.message.depositAddress.toLowerCase() },
      PUB,
    )
    // Same signed message → identical signature.
    expect(mixed).toBe(lower)
  })
})
