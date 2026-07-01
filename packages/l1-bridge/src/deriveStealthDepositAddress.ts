/**
 * Canonical stealth-deposit address derivation.
 *
 * The single source of truth for the full derive chain (ephemeral key → ECDH →
 * recipient hash → refund address → CREATE2 salt → CREATE2 address). Both the
 * gateway (`StealthAddressService.deriveAt`, CCIP even-nonce path) and the mobile
 * client (`StealthAddressAllocator`, odd-nonce path) call this so they derive
 * byte-identical addresses — the load-bearing invariant of client-side address
 * generation. Cross-impl byte-parity (Node vs the mobile foundation fork) is
 * pinned by `test/stealth-derivation-parity*.test.ts`.
 *
 * Pure and synchronous: only `@noble`/`@scure`/viem + Aztec field math, no I/O,
 * no `node:fs` (uses the bundled `StealthDepositBytecode`, never
 * `loadStealthDepositBytecode`), so it runs unchanged on React Native.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { HDKey } from "@scure/bip32"
import type { Address, Hex } from "viem"

import { generateStealthDeposit, generateDeterministicRefundAddress } from "./stealth.js"
import { computeSalt, computeDepositAddress } from "./create2.js"

export interface StealthDepositDerivationInput {
  /** Recipient's compressed secp256k1 spending public key. */
  spendingPublicKey: Hex
  /** Recipient's Aztec L2 address. */
  l2Address: string
  /** HD viewing-key node (xpriv) for deterministic ephemeral keys. */
  viewingKeyNodeXpriv: string
  /** Compressed refund base public key. */
  refundBasePublicKey: Hex
  /** Address nonce (even = gateway/CCIP, odd = client). */
  nonce: bigint
  /** L1 chain id (enters derivation only via the BIP-32 coinType). */
  chainId: bigint
  /** StealthDepositFactory address. */
  factory: Address
  /** ERC20 token address. */
  token: Address
  /** L1 portal address. */
  portal: Address
  /** StealthDeposit creation bytecode (use the bundled `StealthDepositBytecode`). */
  bytecode: Hex
}

export interface StealthDepositDerivation {
  depositAddress: Address
  salt: Hex
  recipientHash: Hex
  refundAddress: Address
  ephemeralPublicKey: Hex
  sharedSecret: bigint
}

/**
 * Derive every sweep-relevant field for one (user keys, nonce). Deterministic:
 * identical inputs always yield identical output, and even/odd nonces yield
 * disjoint addresses (the nonce is bound into the derivation).
 */
export function deriveStealthDepositAddress(
  input: StealthDepositDerivationInput,
): StealthDepositDerivation {
  const viewingKeyNode = HDKey.fromExtendedKey(input.viewingKeyNodeXpriv)

  const stealthParams = generateStealthDeposit(
    input.spendingPublicKey,
    AztecAddress.fromStringUnsafe(input.l2Address),
    input.nonce,
    input.portal,
    input.chainId,
    viewingKeyNode,
  )

  const refundAddress = generateDeterministicRefundAddress(input.refundBasePublicKey, input.nonce)
  const salt = computeSalt(stealthParams.recipientHash, refundAddress, input.token)
  const depositAddress = computeDepositAddress(
    input.factory,
    salt,
    stealthParams.recipientHash,
    refundAddress,
    input.token,
    input.portal,
    input.bytecode,
  )

  return {
    depositAddress,
    salt,
    recipientHash: stealthParams.recipientHash,
    refundAddress,
    ephemeralPublicKey: stealthParams.ephemeralPublicKey,
    sharedSecret: stealthParams.sharedSecret,
  }
}
