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
import type { Address, Hex, LocalAccount, NonceManager } from "viem"

type SignTypedDataArg = Parameters<LocalAccount["signTypedData"]>[0]

export class OperatorSigner {
  private constructor(private readonly account: LocalAccount) {}

  static fromKeyMaterial(opts: {
    label: string
    privateKey?: Hex
    kmsKeyArn?: string
    /** Bundler EOA only: binds viem nonce management at account construction. */
    nonceManager?: NonceManager
  }): OperatorSigner {
    if (opts.kmsKeyArn) {
      throw new Error(
        `OperatorSigner[${opts.label}]: KMS signing not wired yet — port createKmsAccount ` +
          `from ens-gateway (plan §4.7). Use a *_PRIVATE_KEY under IS_TEST_MODE for now.`,
      )
    }
    if (opts.privateKey) {
      return new OperatorSigner(
        privateKeyToAccount(opts.privateKey, opts.nonceManager ? { nonceManager: opts.nonceManager } : undefined),
      )
    }
    throw new Error(`OperatorSigner[${opts.label}]: neither privateKey nor kmsKeyArn set`)
  }

  get address(): Address {
    return this.account.address
  }

  /** The underlying viem account — for building a wallet client that inherits its nonceManager. */
  get localAccount(): LocalAccount {
    return this.account
  }

  signTypedData(typedData: SignTypedDataArg): Promise<Hex> {
    return this.account.signTypedData(typedData)
  }

  /** EIP-191 personal-message signature — the paymaster sponsorship hash (plan §4.3). */
  signMessage(raw: Hex): Promise<Hex> {
    return this.account.signMessage({ message: { raw } })
  }
}
