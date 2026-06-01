/**
 * StealthAddressService — wraps @obsidion/l1-bridge stealth + CREATE2 functions
 * to generate fresh stealth deposit addresses for each ENS resolution.
 */

import {
  generateStealthDeposit,
  generateDeterministicRefundAddress,
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
} from "@obsidion/l1-bridge"
import { HDKey } from "@scure/bip32"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

import type {
  IStealthAddressStore,
  StealthAddressRecord,
} from "../stores/IStealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"
import {
  computeRegistrationMessageHash,
  verifyRegistrationSignature,
  validateSpendingPublicKey,
} from "../utils/register.js"
import type { Address, Hex } from "viem"

export type StealthKeysValidationResult =
  | { ok: true }
  | { ok: false; status: 400 | 401; error: string }

export interface ValidateStealthKeysInput {
  normalizedTag: string
  l2Address: string
  spendingPublicKey: string
  viewingKeyNodeXpriv: string
  refundBasePublicKey: string | undefined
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
  sharedSecret: bigint
}

/**
 * The full set of sweep-relevant fields derived for one (user, nonce). Produced
 * by {@link StealthAddressService.deriveAt} and consumed both by `generate()`
 * (CCIP even-nonce path) and the `POST /register-address` endpoint (client
 * odd-nonce path), which re-derives to verify the client's claimed address.
 */
export interface DerivedStealthFields {
  depositAddress: Address
  salt: Hex
  recipientHash: Hex
  refundAddress: Address
  ephemeralPublicKey: Hex
  sharedSecret: bigint
}

/**
 * Build the persisted record from derived fields. Single source of row shape so
 * the CCIP path and the registration endpoint persist identical structures.
 */
export function toStealthAddressRecord(
  derived: DerivedStealthFields,
  meta: { nonce: bigint; l2Address: string; username: string; createdAt: number },
): StealthAddressRecord {
  return {
    depositAddress: derived.depositAddress,
    salt: derived.salt,
    recipientHash: derived.recipientHash,
    refundAddress: derived.refundAddress,
    ephemeralPublicKey: derived.ephemeralPublicKey,
    sharedSecret: `0x${derived.sharedSecret.toString(16)}` as Hex,
    nonce: meta.nonce.toString(),
    recipient: meta.l2Address as `0x${string}`,
    username: meta.username,
    status: "pending",
    createdAt: meta.createdAt,
  }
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
      spendingPublicKey,
      viewingKeyNodeXpriv,
      refundBasePublicKey,
      stealthSignature,
    } = input

    if (!stealthSignature) {
      return {
        ok: false,
        status: 400,
        error: "stealthSignature required when providing stealth keys",
      }
    }

    const pubKeyResult = validateSpendingPublicKey(spendingPublicKey)
    if (!pubKeyResult.valid) {
      return { ok: false, status: 400, error: pubKeyResult.error }
    }

    if (!isTestMode) {
      const messageHash = computeRegistrationMessageHash(
        normalizedTag,
        spendingPublicKey,
        l2Address,
        viewingKeyNodeXpriv,
        refundBasePublicKey,
      )
      const sigResult = verifyRegistrationSignature(
        stealthSignature,
        messageHash,
        spendingPublicKey,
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
   * @param spendingPublicKey Recipient's compressed secp256k1 spending public key
   * @param l2Address Recipient's Aztec L2 address
   * @param username The ENS username this address is for
   * @param viewingKeyNodeXpriv HD extended private key for deterministic ephemeral keys
   * @returns Generated stealth address and all parameters needed for sweep
   */
  async generate(
    spendingPublicKey: Hex,
    l2Address: string,
    username: string,
    viewingKeyNodeXpriv: string,
    refundBasePublicKey: Hex,
  ): Promise<GeneratedStealthAddress> {
    const nonce = await this.store.nextNonce(username)

    const derived = await this.deriveAt(
      spendingPublicKey,
      l2Address,
      viewingKeyNodeXpriv,
      refundBasePublicKey,
      nonce,
    )

    // Store for sweep poller
    await this.store.addAddress(
      toStealthAddressRecord(derived, { nonce, l2Address, username, createdAt: Date.now() }),
    )

    return {
      depositAddress: derived.depositAddress,
      salt: derived.salt,
      recipientHash: derived.recipientHash,
      ephemeralPublicKey: derived.ephemeralPublicKey,
      sharedSecret: derived.sharedSecret,
    }
  }

  /**
   * Derive every sweep-relevant field for an explicit (user keys, nonce) without
   * allocating a nonce or persisting. The deterministic core shared by the CCIP
   * `generate()` path and the `POST /register-address` re-derive-and-compare. The
   * caller supplies the nonce: `generate()` allocates an even one; the endpoint
   * passes the client-claimed odd one to verify the client's `depositAddress`.
   */
  async deriveAt(
    spendingPublicKey: Hex,
    l2Address: string,
    viewingKeyNodeXpriv: string,
    refundBasePublicKey: Hex,
    nonce: bigint,
  ): Promise<DerivedStealthFields> {
    const { AztecAddress } = await import("@aztec/aztec.js/addresses")

    // Deserialize viewing key node for deterministic ephemeral key derivation
    const viewingKeyNode = HDKey.fromExtendedKey(viewingKeyNodeXpriv)

    // Generate stealth deposit params (deterministic ephemeral key)
    const stealthParams = generateStealthDeposit(
      spendingPublicKey,
      AztecAddress.fromString(l2Address),
      nonce,
      this.config.portalAddress,
      this.config.l1ChainId,
      viewingKeyNode,
    )

    // Derive per-deposit refund address via scalar indexing (base_pubkey * (nonce + 2))
    // Only the user (who holds the base private key) can spend from these addresses
    const refundAddress = generateDeterministicRefundAddress(refundBasePublicKey, nonce)

    // Compute CREATE2 salt and address
    const salt = computeSalt(stealthParams.recipientHash, refundAddress, this.config.tokenAddress)

    const depositAddress = computeDepositAddress(
      this.config.factoryAddress,
      salt,
      stealthParams.recipientHash,
      refundAddress,
      this.config.tokenAddress,
      this.config.portalAddress,
      this.bytecode,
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
}
