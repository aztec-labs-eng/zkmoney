/**
 * SigningService — ECDSA signing for CCIP-Read gateway responses.
 *
 * Signs responses so the on-chain resolver can verify them.
 * Signature covers: keccak256(resolverAddress || extraData || depositAddress || expires)
 * with EIP-191 prefix ("\x19Ethereum Signed Message:\n32").
 */

import { privateKeyToAccount } from "viem/accounts"
import { keccak256, encodePacked, hexToBytes } from "viem"

import type { GatewayConfig } from "../utils/config.js"

export class SigningService {
  private account: ReturnType<typeof privateKeyToAccount>
  private resolverAddress: `0x${string}`

  constructor(config: GatewayConfig) {
    this.account = privateKeyToAccount(config.signerPrivateKey)
    this.resolverAddress = config.resolverAddress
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

  /**
   * Sign the `/deposit-address` response for the zk.money web page. The SPA
   * verifies this signature recovers to {@link signerAddress} before rendering
   * the address (so a tampered/substituted address fails closed).
   *
   * MUST match the client's `depositDigest` byte-for-byte
   * (`packages/zk-money-web/src/lib/gatewayClient.ts`): the EIP-191
   * personal-sign of
   * `keccak256(abi.encodePacked(tag, depositAddress, token, chainId, expires))`.
   */
  async signDepositResponse(
    tag: string,
    depositAddress: `0x${string}`,
    token: `0x${string}`,
    chainId: bigint,
    expires: bigint,
  ): Promise<`0x${string}`> {
    const digest = keccak256(
      encodePacked(
        ["string", "address", "address", "uint256", "uint64"],
        [tag, depositAddress, token, chainId, expires],
      ),
    )
    return this.account.signMessage({ message: { raw: hexToBytes(digest) } })
  }
}
