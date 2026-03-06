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

import StealthAddressStore from "../stores/StealthAddressStore.js"
import type { GatewayConfig } from "../utils/config.js"

export interface GeneratedStealthAddress {
  depositAddress: `0x${string}`
  salt: `0x${string}`
  recipientHash: `0x${string}`
  ephemeralPublicKey: `0x${string}`
  sharedSecret: bigint
  stealthTag: `0x${string}`
  nonce: bigint
}

export class StealthAddressService {
  private bytecode: `0x${string}`
  private config: GatewayConfig

  constructor(config: GatewayConfig) {
    this.config = config
    this.bytecode = loadStealthDepositBytecode()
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
  generate(
    spendingPublicKey: `0x${string}`,
    l2Address: `0x${string}`,
    username: string,
    viewingKeyNodeXpriv: string,
  ): GeneratedStealthAddress {
    const nonce = StealthAddressStore.nextNonce(username)

    // Deserialize viewing key node for deterministic ephemeral key derivation
    const viewingKeyNode = HDKey.fromExtendedKey(viewingKeyNodeXpriv)

    // Generate stealth deposit params (deterministic ephemeral key)
    const stealthParams = generateStealthDeposit(
      spendingPublicKey,
      l2Address,
      nonce,
      this.config.portalAddress,
      this.config.l1ChainId,
      viewingKeyNode,
    )

    // Derive per-user refund address from the same viewing key node
    const refundAddress = generateDeterministicRefundAddress(
      viewingKeyNode,
      nonce,
      this.config.l1ChainId,
    )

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

    // Store for sweep poller
    StealthAddressStore.addAddress({
      depositAddress,
      salt,
      recipientHash: stealthParams.recipientHash,
      refundAddress,
      ephemeralPublicKey: stealthParams.ephemeralPublicKey,
      sharedSecret: stealthParams.sharedSecret.toString(),
      stealthTag: stealthParams.stealthTag,
      nonce: nonce.toString(),
      recipient: l2Address,
      username,
      status: "pending",
      createdAt: Date.now(),
    })

    // TODO: all we need to return here is the deposit address?

    return {
      depositAddress,
      salt,
      recipientHash: stealthParams.recipientHash,
      ephemeralPublicKey: stealthParams.ephemeralPublicKey,
      sharedSecret: stealthParams.sharedSecret,
      stealthTag: stealthParams.stealthTag,
      nonce,
    }
  }
}
