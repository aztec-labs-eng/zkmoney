import { type Address, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import {
  type PackedUserOperation,
  encodeOxidePaymasterData,
  getPaymasterHash,
  packPaymasterAndData,
} from "@oxide/l1-contracts"

import { ENTRYPOINT } from "../../clients.js"
import type { PaymasterService, Sponsorship } from "./paymaster_service.js"

export interface SelfPaymasterConfig {
  /** Verifying OxidePaymaster that trusts the signer key. */
  paymaster: Address
  /** Raw dev key that signs sponsorships (anvil/sandbox only). */
  signerPrivateKey: Hex
  /** Seconds a sponsorship stays valid; its `validUntil` is now + this. */
  validityWindowSeconds: number
  /** Gas the EntryPoint allots to the paymaster's validate/postOp hooks. */
  verificationGasLimit: bigint
  postOpGasLimit: bigint
}

/** Signs sponsorships for our own verifying paymaster contract. */
export class SelfPaymasterService implements PaymasterService {
  private readonly signer: PrivateKeyAccount

  constructor(
    private readonly config: SelfPaymasterConfig,
    private readonly publicClient: PublicClient,
  ) {
    this.signer = privateKeyToAccount(config.signerPrivateKey)
  }

  getInfo(): Record<string, unknown> {
    return {
      service: "paymaster",
      entryPoint: ENTRYPOINT,
      mode: "self",
      paymaster: this.config.paymaster,
      signer: this.signer.address,
    }
  }

  /** The paymaster hash binds the op's gas fields, so they are echoed as part of the sponsorship. */
  async sponsor(op: PackedUserOperation): Promise<Sponsorship> {
    const { paymaster, verificationGasLimit, postOpGasLimit } = this.config
    const validAfter = 0n
    // Validity anchors on chain time, not wall clock: the EntryPoint checks validUntil against
    // block.timestamp and the local Aztec sandbox warps anvil time ahead of wall time (a
    // wall-clock validUntil there can expire at birth).
    const { timestamp } = await this.publicClient.getBlock({ blockTag: "latest" })
    const validUntil = timestamp + BigInt(this.config.validityWindowSeconds)

    const unsignedPaymasterAndData = packPaymasterAndData(
      paymaster,
      verificationGasLimit,
      postOpGasLimit,
      encodeOxidePaymasterData(validUntil, validAfter),
    )
    const hash = await getPaymasterHash(
      this.publicClient,
      paymaster,
      { ...op, paymasterAndData: unsignedPaymasterAndData, signature: "0x" },
      validUntil,
      validAfter,
    )
    const sponsorSig = await this.signer.signMessage({ message: { raw: hash } })
    const paymasterAndData = packPaymasterAndData(
      paymaster,
      verificationGasLimit,
      postOpGasLimit,
      encodeOxidePaymasterData(validUntil, validAfter, sponsorSig),
    )
    return {
      accountGasLimits: op.accountGasLimits,
      preVerificationGas: op.preVerificationGas,
      gasFees: op.gasFees,
      paymasterAndData,
      validUntil,
      validAfter,
    }
  }
}
