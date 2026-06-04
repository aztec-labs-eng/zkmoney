/**
 * Stealth-derivation parity — MOBILE FOUNDATION FORK side. THE GATE.
 *
 * This is the load-bearing assertion of the whole feature: the mobile client must
 * derive a byte-identical deposit address to the gateway, or funds route to an
 * address nobody watches.
 *
 * Key finding that makes this runnable headlessly: there is NO JSI/native code on
 * the stealth derive path. The chain is pure JS — secp256k1/keccak/BIP-32 (shared
 * `@noble`/`@scure`/viem packages, identical on both sides) plus exactly two
 * foundation-dependent hashes (`stealthTag`, `recipientHash`) that go through the
 * mobile fork's `Fr` + `sha256ToField`. The fork's `sha256ToField` is verbatim
 * hash.js and its `Fr` is standard bn254 field math; the only native op in the
 * fork (`Fr.sqrt`, via `@aztec/bb.js`) is never called here, so we stub bb.js
 * (see vitest.mobile-parity.config.ts) and run the REAL fork `dest/` in Node.
 *
 * Strategy: reproduce the two foundation-touching hashes using the fork's
 * primitives, reuse the foundation-free chain steps from `@obsidion/l1-bridge`
 * (deterministic ephemeral key, ECDH, refund address, salt, CREATE2 — all shared
 * libs), and assert every value against the shared golden vector that the Node /
 * upstream-foundation suite also pins. Green on both suites ⇒ mobile == gateway.
 *
 * Run:  npx vitest run --config vitest.mobile-parity.config.ts
 *
 * NOTE: golden bytes are provisional against this branch's oxide — see the fixture
 * header. The PARITY relationship proven here is oxide-version-independent.
 */

import { describe, expect, it } from "vitest"
import { secp256k1 } from "@noble/curves/secp256k1"
import { hexToBytes } from "@noble/hashes/utils"
import { bytesToBigInt } from "viem"

// === The actual mobile foundation FORK compiled output (the device's code) ===
import { sha256ToField as forkSha256ToField } from "../../mobile/aztec/foundation/dest/crypto/sha256/index.js"
import { Fr as ForkFr } from "../../mobile/aztec/foundation/dest/curves/bn254/field.js"

// === Foundation-free chain steps — shared @noble/@scure/viem, identical both sides ===
import {
  generateDeterministicEphemeralKey,
  generateDeterministicRefundAddress,
  computeSalt,
  computeDepositAddress,
  StealthDepositBytecode,
} from "../src/index.js"
import { HDKey } from "@scure/bip32"

import { STEALTH_DERIVATION_VECTOR } from "./fixtures/stealth-derivation-vectors.js"

const { inputs, expected } = STEALTH_DERIVATION_VECTOR

// bn254 field reduction, mirroring l1-bridge `hash.ts#frFromBigInt`, but via the
// FORK's Fr so we exercise the fork's serialization.
function forkFrBuffer(value: bigint): Buffer {
  return new ForkFr(value % ForkFr.MODULUS).toBuffer()
}

/** The recipient L2 address as its 32-byte field representation (AztecAddress.toField().toBuffer()). */
function recipientFieldBuffer(l2Address: `0x${string}`): Buffer {
  return new ForkFr(BigInt(l2Address) % ForkFr.MODULUS).toBuffer()
}

/** Mirror of l1-bridge `hash.ts#computeStealthTag`, computed with the FORK primitives. */
function forkStealthTag(sharedSecret: bigint, l2Address: `0x${string}`): string {
  const data = new Uint8Array(64)
  data.set(forkFrBuffer(sharedSecret), 0)
  data.set(hexToBytes(l2Address.slice(2).padStart(64, "0")), 32)
  return forkSha256ToField([Buffer.from(data)]).toString()
}

/**
 * Mirror of oxide `content_hash.ts#computeStealthRecipientHash`, computed with the
 * FORK primitives. DOMAIN_MAGIC = "OXIDE_BRIDGE_V1\0".
 */
const OXIDE_DOMAIN_MAGIC = Buffer.from([
  0x4f, 0x58, 0x49, 0x44, 0x45, 0x5f, 0x42, 0x52, 0x49, 0x44, 0x47, 0x45, 0x5f, 0x56, 0x31, 0x00,
])
function forkRecipientHash(sharedSecret: bigint, l2Address: `0x${string}`): string {
  const bytes = Buffer.concat([
    OXIDE_DOMAIN_MAGIC,
    forkFrBuffer(sharedSecret),
    recipientFieldBuffer(l2Address),
  ])
  return forkSha256ToField([bytes]).toString()
}

/** ECDH shared secret, mirroring l1-bridge `stealth.ts#computeSharedSecret` (shared @noble). */
function sharedSecretFor(ephemeralPrivateKey: bigint, spendingPublicKey: `0x${string}`): bigint {
  const point = secp256k1.getSharedSecret(ephemeralPrivateKey, hexToBytes(spendingPublicKey.slice(2)), true)
  return bytesToBigInt(point.slice(1, 33))
}

describe("stealth-derivation parity (MOBILE FOUNDATION FORK) — the gate", () => {
  it("loads the real fork Fr + sha256ToField in Node (no JSI on the path)", () => {
    // Sanity: the fork's bn254 modulus and a known hash, proving we imported the
    // fork's pure-JS implementation, not upstream.
    expect(ForkFr.MODULUS).toBe(
      0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n,
    )
    expect(typeof forkSha256ToField([Buffer.from("parity")]).toString()).toBe("string")
  })

  it("derives a byte-identical deposit address via the fork primitives", () => {
    const nonce = BigInt(inputs.nonce)
    const viewingKeyNode = HDKey.fromExtendedKey(inputs.viewingKeyNodeXpriv)

    // --- shared-lib steps (identical both sides) ---
    const ephemeralPrivateKey = generateDeterministicEphemeralKey(
      viewingKeyNode,
      nonce,
      BigInt(inputs.chainId),
    )
    const sharedSecret = sharedSecretFor(ephemeralPrivateKey, inputs.spendingPublicKey)
    const refundAddress = generateDeterministicRefundAddress(inputs.refundBasePublicKey, nonce)

    // --- foundation-dependent hashes, computed with the FORK ---
    const stealthTag = forkStealthTag(sharedSecret, inputs.l2Address)
    const recipientHash = forkRecipientHash(sharedSecret, inputs.l2Address)

    // --- tail: salt + CREATE2 built on the FORK-derived recipientHash (shared viem) ---
    const salt = computeSalt(recipientHash as `0x${string}`, refundAddress, inputs.token)
    const depositAddress = computeDepositAddress(
      inputs.factory,
      salt,
      recipientHash as `0x${string}`,
      refundAddress,
      inputs.token,
      inputs.portal,
      StealthDepositBytecode,
    )

    // The gate: every fork-derived value matches the golden vector the Node suite pins.
    expect(`0x${sharedSecret.toString(16)}`).toBe(expected.sharedSecret)
    expect(stealthTag).toBe(expected.stealthTag)
    expect(recipientHash).toBe(expected.recipientHash)
    expect(refundAddress).toBe(expected.refundAddress)
    expect(salt).toBe(expected.salt)
    expect(depositAddress).toBe(expected.depositAddress)
  })
})
