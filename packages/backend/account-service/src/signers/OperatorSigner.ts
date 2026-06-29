/**
 * OperatorSigner — KMS-or-privkey signing for the service's operator keys
 * (plan §4.7). Mirrors ens-gateway's SigningService: a raw private key in
 * dev/IS_TEST_MODE, AWS KMS in staging/prod.
 *
 * KMS is not wired yet — porting ens-gateway's `createKmsAccount` (secp256k1
 * KMS -> viem LocalAccount) is the production follow-up. The domainOwner signs
 * EIP-712 over secp256k1, so the same KMS path applies once ported.
 */

import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex, LocalAccount } from "viem"

type SignTypedDataArg = Parameters<LocalAccount["signTypedData"]>[0]

export class OperatorSigner {
  private constructor(private readonly account: LocalAccount) {}

  static fromKeyMaterial(opts: {
    label: string
    privateKey?: Hex
    kmsKeyArn?: string
  }): OperatorSigner {
    if (opts.kmsKeyArn) {
      throw new Error(
        `OperatorSigner[${opts.label}]: KMS signing not wired yet — port createKmsAccount ` +
          `from ens-gateway (plan §4.7). Use a *_PRIVATE_KEY under IS_TEST_MODE for now.`,
      )
    }
    if (opts.privateKey) {
      return new OperatorSigner(privateKeyToAccount(opts.privateKey))
    }
    throw new Error(`OperatorSigner[${opts.label}]: neither privateKey nor kmsKeyArn set`)
  }

  get address(): Address {
    return this.account.address
  }

  signTypedData(typedData: SignTypedDataArg): Promise<Hex> {
    return this.account.signTypedData(typedData)
  }
}
