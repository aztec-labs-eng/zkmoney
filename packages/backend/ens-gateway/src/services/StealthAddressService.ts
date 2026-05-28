/**
 * StealthAddressService — wraps @obsidion/l1-bridge stealth + CREATE2 functions
 * to generate fresh stealth deposit addresses for each ENS resolution.
 */

import {
  generateStealthDeposit,
  generateDeterministicRecoveryAddress,
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
} from "@obsidion/l1-bridge"
import { HDKey } from "@scure/bip32"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

import type { IStealthAddressStore } from "../stores/IStealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"
import {
  computeRegistrationMessageHash,
  verifyRegistrationSignature,
  validateResolverPublicKey,
} from "../utils/register.js"
import type { Address, Hex } from "viem"

export type StealthKeysValidationResult =
  | { ok: true }
  | { ok: false; status: 400 | 401; error: string }

export interface ValidateStealthKeysInput {
  normalizedTag: string
  l2Address: string
  resolverPublicKey: string
  resolverKeyNodeXpriv: string
  baseRecoveryPublicKey: string | undefined
  stealthSignature: string | undefined
}

/**
 * Result returned by `StealthAddressService.generate`.
 *
 * Neither `stealthTag` nor `nonce` is on this surface: the L2 bridge's
 * `claim(recipient, amount, shared_secret, message_leaf_index)` recomputes
 * the stealth tag internally from `(shared_secret, recipient)`, so the
 * gateway no longer threads either field to the relayer. `nonce` is still
 * tracked internally for deterministic ephemeral-key derivation and
 * deterministic refund-address derivation.
 */
export interface GeneratedStealthAddress {
  depositAddress: Address
  salt: Hex
  recipientHash: Hex
  ephemeralPublicKey: Hex
  /** ECDH shared secret (= spec `salt`) — needed for L2 claim */
  blindingSalt: bigint
  nonce: bigint
}

export class StealthAddressService {
  private bytecode: Hex
  private config: GatewayConfig
  private store: IStealthAddressStore

  constructor(config: GatewayConfig, store: IStealthAddressStore) {
    this.config = config
    this.store = store
    this.bytecode = loadStealthDepositBytecode()
  }

  /**
   * Validates stealth registration when both spending public key and viewing key node are provided.
   */
  static validateStealthKeys(
    input: ValidateStealthKeysInput,
    isTestMode: boolean,
  ): StealthKeysValidationResult {
    const {
      normalizedTag,
      l2Address,
      resolverPublicKey,
      resolverKeyNodeXpriv,
      baseRecoveryPublicKey,
      stealthSignature,
    } = input

    if (!stealthSignature) {
      return {
        ok: false,
        status: 400,
        error: "stealthSignature required when providing stealth keys",
      }
    }

    const pubKeyResult = validateResolverPublicKey(resolverPublicKey)
    if (!pubKeyResult.valid) {
      return { ok: false, status: 400, error: pubKeyResult.error }
    }

    if (!isTestMode) {
      const messageHash = computeRegistrationMessageHash(
        normalizedTag,
        resolverPublicKey,
        l2Address,
        resolverKeyNodeXpriv,
        baseRecoveryPublicKey,
      )
      const sigResult = verifyRegistrationSignature(
        stealthSignature,
        messageHash,
        resolverPublicKey,
      )
      if (!sigResult.valid) {
        return {
          ok: false,
          status: 401,
          error: `Invalid stealth signature: ${sigResult.error}`,
        }
      }
    }

    console.log(`[StealthAddressService] ✅ Stealth keys verified for ${normalizedTag}`)
    return { ok: true }
  }

  /**
   * Generate a fresh stealth deposit address for a recipient.
   *
   * Uses deterministic ephemeral key derivation from the user's viewing key node.
   *
   * @param resolverPublicKey Recipient's compressed secp256k1 spending public key
   * @param l2Address Recipient's Aztec L2 address
   * @param username The ENS username this address is for
   * @param resolverKeyNodeXpriv HD extended private key for deterministic ephemeral keys
   * @returns Generated stealth address and all parameters needed for sweep
   */
  async generate(
    resolverPublicKey: Hex,
    l2Address: string,
    username: string,
    resolverKeyNodeXpriv: string,
    baseRecoveryPublicKey: Hex,
  ): Promise<GeneratedStealthAddress> {
    const { AztecAddress } = await import("@aztec/aztec.js/addresses")
    const nonce = await this.store.nextNonce(username)

    // Deserialize viewing key node for deterministic ephemeral key derivation
    const resolverKeyNode = HDKey.fromExtendedKey(resolverKeyNodeXpriv)

    // Generate stealth deposit params (deterministic ephemeral key)
    const stealthParams = generateStealthDeposit(
      resolverPublicKey,
      AztecAddress.fromString(l2Address),
      nonce,
      this.config.portalAddress,
      this.config.l1ChainId,
      resolverKeyNode,
    )

    // Derive per-deposit recovery address via scalar indexing (base_pubkey * (nonce + 2))
    // Only the user (who holds the base private key) can spend from these addresses
    const recoveryAddress = generateDeterministicRecoveryAddress(baseRecoveryPublicKey, nonce)

    // Compute CREATE2 salt and address. Per-resolution uniqueness flows
    // through `recipientHash` (which already embeds the gateway's salt)
    // plus the per-resolution recoveryAddress, so no nonce is needed in
    // the salt itself.
    const salt = computeSalt(stealthParams.recipientHash, recoveryAddress, this.config.tokenAddress)

    const depositAddress = computeDepositAddress(
      this.config.factoryAddress,
      salt,
      stealthParams.recipientHash,
      recoveryAddress,
      this.config.tokenAddress,
      this.config.portalAddress,
      this.bytecode,
    )

    // Store for sweep poller
    await this.store.addAddress({
      depositAddress,
      salt,
      recipientHash: stealthParams.recipientHash,
      recoveryAddress,
      ephemeralPublicKey: stealthParams.ephemeralPublicKey,
      blindingSalt: `0x${stealthParams.salt.toString(16)}` as `0x${string}`,
      nonce: nonce.toString(),
      recipient: l2Address as `0x${string}`,
      username,
      status: "pending",
      createdAt: Date.now(),
    })

    return {
      depositAddress,
      salt,
      recipientHash: stealthParams.recipientHash,
      ephemeralPublicKey: stealthParams.ephemeralPublicKey,
      blindingSalt: stealthParams.salt,
      nonce,
    }
  }
}
