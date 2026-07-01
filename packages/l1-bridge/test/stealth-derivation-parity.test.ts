/**
 * Stealth-derivation parity — Node / upstream `@aztec/foundation` side.
 *
 * Pins the canonical bytes of the full derivation chain against the shared
 * `STEALTH_DERIVATION_VECTOR` fixture. The mobile-fork suite
 * (`packages/mobile/obsidion/l1-bridge-mobile/test/stealth-derivation-parity.test.ts`)
 * asserts the SAME fixture, so a green run on both sides proves the mobile
 * runtime derives byte-identical deposit addresses to the gateway.
 *
 * This suite reproduces exactly the sequence in the gateway's
 * `StealthAddressService.generate()` (the row source of truth) so any drift in
 * that sequence surfaces here.
 *
 * NOTE: the `expected` bytes are provisional against this branch's oxide — see
 * the fixture header. If this suite fails after an oxide bump, regenerate the
 * vector (scripts/gen-stealth-parity-vector.mjs) rather than assuming a bug.
 */

import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"

import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
  generateStealthDeposit,
  generateDeterministicEphemeralKey,
  generateDeterministicRefundAddress,
  computeSalt,
  computeDepositAddress,
  deriveStealthDepositAddress,
  StealthDepositBytecode,
} from "../src/index.js"
import { HDKey } from "@scure/bip32"

import { STEALTH_DERIVATION_VECTOR } from "./fixtures/stealth-derivation-vectors.js"

const { inputs, expected } = STEALTH_DERIVATION_VECTOR

/** Run the full chain exactly as `StealthAddressService.generate()` does. */
function deriveChain(nonce: bigint) {
  const viewingKeyNode = HDKey.fromExtendedKey(inputs.viewingKeyNodeXpriv)

  const ephemeralPrivateKey = generateDeterministicEphemeralKey(
    viewingKeyNode,
    nonce,
    BigInt(inputs.chainId),
  )

  const stealthParams = generateStealthDeposit(
    inputs.spendingPublicKey,
    AztecAddress.fromStringUnsafe(inputs.l2Address),
    nonce,
    inputs.portal,
    BigInt(inputs.chainId),
    viewingKeyNode,
  )

  const refundAddress = generateDeterministicRefundAddress(inputs.refundBasePublicKey, nonce)
  const salt = computeSalt(stealthParams.recipientHash, refundAddress, inputs.token)
  const depositAddress = computeDepositAddress(
    inputs.factory,
    salt,
    stealthParams.recipientHash,
    refundAddress,
    inputs.token,
    inputs.portal,
    StealthDepositBytecode,
  )

  return { ephemeralPrivateKey, stealthParams, refundAddress, salt, depositAddress }
}

describe("stealth-derivation parity (Node / upstream foundation)", () => {
  it("reproduces the full golden vector byte-for-byte", () => {
    const { ephemeralPrivateKey, stealthParams, refundAddress, salt, depositAddress } = deriveChain(
      BigInt(inputs.nonce),
    )

    expect(`0x${ephemeralPrivateKey.toString(16)}`).toBe(expected.ephemeralPrivateKey)
    expect(stealthParams.ephemeralPublicKey).toBe(expected.ephemeralPublicKey)
    expect(`0x${stealthParams.sharedSecret.toString(16)}`).toBe(expected.sharedSecret)
    expect(stealthParams.stealthTag).toBe(expected.stealthTag)
    expect(stealthParams.recipientHash).toBe(expected.recipientHash)
    expect(refundAddress).toBe(expected.refundAddress)
    expect(salt).toBe(expected.salt)
    expect(depositAddress).toBe(expected.depositAddress)
  })

  it("re-derives the pinned user keys from the secret (fixture self-consistency)", () => {
    const stealthKeys = deriveStealthKeys(inputs.secretKey)
    const refundKeys = deriveRefundBaseKeys(inputs.secretKey)
    const viewingKeyNode = extractViewingKeyNode(stealthKeys.viewingPrivateKey)

    expect(stealthKeys.spendingPublicKey).toBe(inputs.spendingPublicKey)
    expect(`0x${stealthKeys.viewingPrivateKey.toString(16)}`).toBe(inputs.viewingPrivateKey)
    expect(viewingKeyNode.privateExtendedKey).toBe(inputs.viewingKeyNodeXpriv)
    expect(refundKeys.refundBasePublicKey).toBe(inputs.refundBasePublicKey)
  })

  it("pins the canonical deriveStealthDepositAddress helper to the golden vector", () => {
    // The shared helper both the gateway and the client call. Pinning it here
    // guarantees they cannot silently diverge from the golden bytes.
    const d = deriveStealthDepositAddress({
      spendingPublicKey: inputs.spendingPublicKey,
      l2Address: inputs.l2Address,
      viewingKeyNodeXpriv: inputs.viewingKeyNodeXpriv,
      refundBasePublicKey: inputs.refundBasePublicKey,
      nonce: BigInt(inputs.nonce),
      chainId: BigInt(inputs.chainId),
      factory: inputs.factory,
      token: inputs.token,
      portal: inputs.portal,
      bytecode: StealthDepositBytecode,
    })

    expect(d.depositAddress).toBe(expected.depositAddress)
    expect(d.salt).toBe(expected.salt)
    expect(d.recipientHash).toBe(expected.recipientHash)
    expect(d.refundAddress).toBe(expected.refundAddress)
    expect(d.ephemeralPublicKey).toBe(expected.ephemeralPublicKey)
    expect(`0x${d.sharedSecret.toString(16)}`).toBe(expected.sharedSecret)
  })

  it("derives deterministically and differently for even vs odd nonce", () => {
    // Same inputs, adjacent parities → fully deterministic but disjoint addresses.
    const odd = deriveChain(1n)
    const evenA = deriveChain(2n)
    const evenB = deriveChain(2n)

    expect(evenA.depositAddress).toBe(evenB.depositAddress) // deterministic
    expect(odd.depositAddress).not.toBe(evenA.depositAddress) // parity-disjoint
    expect(odd.refundAddress).not.toBe(evenA.refundAddress)
  })
})
