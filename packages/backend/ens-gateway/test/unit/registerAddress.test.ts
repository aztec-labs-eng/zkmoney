/**
 * Address-registration signing scheme — gateway side.
 *
 * The CROSS_SUITE_VECTOR below is duplicated verbatim in the mobile signer test
 * (`packages/mobile/wallet-mobile/__tests__/addressRegistrationAuth.test.ts`).
 * Both suites assert the same `messageHashHex` and the same recovered
 * `spendingPublicKey`, which is what proves the two implementations (gateway
 * `@noble/hashes/sha2` + standalone recover; mobile `@aztec/foundation` sha256 +
 * instance recover) agree byte-for-byte despite using different crypto APIs.
 * If you change the message schema, regenerate and update BOTH files.
 */

import { describe, it, expect } from "vitest"
import { secp256k1 } from "@noble/curves/secp256k1"
import { hexToBytes, bytesToHex } from "@noble/hashes/utils"

import {
  ADDRESS_REGISTRATION_DOMAIN,
  ADDRESS_REGISTRATION_WINDOW_S,
  computeAddressRegistrationMessageHash,
  isAddressRegistrationTimestampFresh,
  serializeAddressRegistrationPreimage,
  signAddressRegistration,
  verifyAddressRegistrationSignature,
  type AddressRegistrationMessage,
} from "../../src/utils/registerAddress.js"
import { computeRegistrationMessageHash } from "../../src/utils/register.js"

// ── Cross-suite vector (keep in lockstep with the mobile test) ───────────────────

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

const PRIV = hexToBytes(CROSS_SUITE_VECTOR.privateKeyHex.slice(2))
const PUB = CROSS_SUITE_VECTOR.spendingPublicKey as `0x${string}`

describe("address-registration message schema", () => {
  it("uses a domain distinct from ENS registration (no cross-replay)", () => {
    expect(ADDRESS_REGISTRATION_DOMAIN).toBe("OBSIDION_STEALTH_ADDR_REGISTER:")
    expect(ADDRESS_REGISTRATION_DOMAIN).not.toBe("OBSIDION_ENS_REGISTER:")
  })

  it("matches the pinned cross-suite preimage and hash", () => {
    expect(serializeAddressRegistrationPreimage(CROSS_SUITE_VECTOR.message)).toBe(
      CROSS_SUITE_VECTOR.preimage,
    )
    const hash = computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message)
    expect(`0x${bytesToHex(hash)}`).toBe(CROSS_SUITE_VECTOR.messageHashHex)
  })

  it("lowercases depositAddress so mixed-case yields the same hash", () => {
    const lower = computeAddressRegistrationMessageHash({
      ...CROSS_SUITE_VECTOR.message,
      depositAddress: CROSS_SUITE_VECTOR.message.depositAddress.toLowerCase(),
    })
    const upper = computeAddressRegistrationMessageHash({
      ...CROSS_SUITE_VECTOR.message,
      depositAddress: CROSS_SUITE_VECTOR.message.depositAddress.toUpperCase().replace("0X", "0x"),
    })
    expect(bytesToHex(lower)).toBe(bytesToHex(upper))
  })

  it("produces a different hash than an ENS-registration message (domain separation)", () => {
    const addrHash = computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message)
    const ensHash = computeRegistrationMessageHash("alice", PUB, "0x11", "xpriv", undefined)
    expect(bytesToHex(addrHash)).not.toBe(bytesToHex(ensHash))
  })

  it("changes the hash when any bound field changes", () => {
    const base = bytesToHex(computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message))
    const mutations: Partial<AddressRegistrationMessage>[] = [
      { tag: "bob" },
      { addressNonce: 3n },
      { depositAddress: "0x0000000000000000000000000000000000000001" },
      { rollupId: "2" },
      { timestamp: 1717200001 },
    ]
    for (const m of mutations) {
      const label = Object.keys(m)[0]
      const mutated = bytesToHex(
        computeAddressRegistrationMessageHash({ ...CROSS_SUITE_VECTOR.message, ...m }),
      )
      expect(mutated, `mutating ${label} should change the hash`).not.toBe(base)
    }
  })
})

describe("address-registration sign / verify", () => {
  it("round-trips: a message signed by the spending key verifies against its pubkey", () => {
    const sig = signAddressRegistration(CROSS_SUITE_VECTOR.message, PRIV, PUB)
    const hash = computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message)
    expect(verifyAddressRegistrationSignature(sig, hash, PUB)).toEqual({ valid: true })
  })

  it("rejects a signature from a different spending key", () => {
    const attackerPriv = new Uint8Array(32)
    attackerPriv[31] = 9
    const attackerPub = `0x${bytesToHex(secp256k1.getPublicKey(attackerPriv, true))}` as `0x${string}`

    // Attacker signs the victim's exact message with their own key…
    const sig = signAddressRegistration(CROSS_SUITE_VECTOR.message, attackerPriv, attackerPub)
    const hash = computeAddressRegistrationMessageHash(CROSS_SUITE_VECTOR.message)

    // …but verification against the VICTIM's resolved key must fail.
    expect(verifyAddressRegistrationSignature(sig, hash, PUB).valid).toBe(false)
  })

  it("rejects a signature when any bound field is tampered after signing", () => {
    const sig = signAddressRegistration(CROSS_SUITE_VECTOR.message, PRIV, PUB)
    const tamperedHash = computeAddressRegistrationMessageHash({
      ...CROSS_SUITE_VECTOR.message,
      addressNonce: 999n,
    })
    expect(verifyAddressRegistrationSignature(sig, tamperedHash, PUB).valid).toBe(false)
  })
})

describe("address-registration freshness window", () => {
  const now = 2_000_000_000

  it("accepts a timestamp at exactly the window boundary", () => {
    expect(isAddressRegistrationTimestampFresh(now - ADDRESS_REGISTRATION_WINDOW_S, now)).toBe(true)
    expect(isAddressRegistrationTimestampFresh(now + ADDRESS_REGISTRATION_WINDOW_S, now)).toBe(true)
  })

  it("rejects a timestamp just beyond the window (replay guard)", () => {
    expect(isAddressRegistrationTimestampFresh(now - ADDRESS_REGISTRATION_WINDOW_S - 1, now)).toBe(
      false,
    )
  })

  it("defaults the window to 300 seconds", () => {
    expect(ADDRESS_REGISTRATION_WINDOW_S).toBe(300)
  })
})
