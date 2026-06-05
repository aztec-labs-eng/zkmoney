/**
 * SigningService — ECDSA signing for CCIP-Read gateway responses.
 *
 * Signs responses so the on-chain resolver can verify them.
 * Signature covers: keccak256(resolverAddress || extraData || depositAddress || expires)
 * with EIP-191 prefix ("\x19Ethereum Signed Message:\n32").
 *
 * Signer source is decided at construction time from GatewayConfig:
 *   - `signerPrivateKey` set -> viem privateKeyToAccount (dev tier)
 *   - `signerKmsKeyArn` set  -> AWS KMS via kmsAccount.ts (staging / prod)
 *
 * Either way, the resulting viem LocalAccount has the same signMessage
 * shape; the on-chain resolver can't tell which signer produced the
 * signature.
 */

import { privateKeyToAccount } from "viem/accounts"
import type { LocalAccount } from "viem"
import { keccak256, encodePacked, hexToBytes } from "viem"

import type { GatewayConfig } from "../utils/config.js"
import { createKmsAccount } from "../utils/kmsAccount.js"

export class SigningService {
  private account: LocalAccount
  private resolverAddress: `0x${string}`

  private constructor(account: LocalAccount, resolverAddress: `0x${string}`) {
    this.account = account
    this.resolverAddress = resolverAddress
  }

  static async create(config: GatewayConfig): Promise<SigningService> {
    let account: LocalAccount
    if (config.signerKmsKeyArn) {
      account = await createKmsAccount({ keyArn: config.signerKmsKeyArn })
    } else if (config.signerPrivateKey) {
      account = privateKeyToAccount(config.signerPrivateKey)
    } else {
      throw new Error(
        "SigningService.create: neither signerKmsKeyArn nor signerPrivateKey set on config",
      )
    }
    return new SigningService(account, config.resolverAddress)
  }

  /** The signer's address — must match what's set on the on-chain resolver */
  get signerAddress(): `0x${string}` {
    return this.account.address
  }

  /**
   * Sign a gateway response for resolveWithProof.
   *
   * @param extraData The original callData passed through from resolve()
   * @param depositAddress The stealth deposit address
   * @param expires Expiry timestamp (unix seconds)
   * @returns ECDSA signature (65 bytes, r || s || v)
   */
  async sign(
    extraData: `0x${string}`,
    depositAddress: `0x${string}`,
    expires: bigint,
  ): Promise<`0x${string}`> {
    // Match the on-chain verification:
    // keccak256(abi.encodePacked(resolver_address, extraData, depositAddress, expires))
    const messageHash = keccak256(
      encodePacked(
        ["address", "bytes", "address", "uint64"],
        [this.resolverAddress, extraData, depositAddress, expires],
      ),
    )

    // Sign with EIP-191 personal sign prefix (matches _toEthSignedMessageHash on-chain)
    const signature = await this.account.signMessage({
      message: { raw: hexToBytes(messageHash) },
    })

    return signature
  }
}
