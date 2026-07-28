/**
 * OperatorSigner — KMS-or-privkey signing for the service's operator keys
 * (plan §4.7). Mirrors ens-gateway's SigningService: a raw private key in
 * dev/IS_TEST_MODE, AWS KMS in staging/prod.
 *
 * The KMS path (createKmsAccount, secp256k1 KMS -> viem LocalAccount) fetches
 * the public key at construction, so fromKeyMaterial is async. The domainOwner
 * signs EIP-712 over secp256k1, so the same KMS account serves all three roles.
 */

import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex, LocalAccount } from "viem"
import { createKmsAccount } from "./kmsAccount.js"

type SignTypedDataArg = Parameters<LocalAccount["signTypedData"]>[0]

export class OperatorSigner {
  private constructor(private readonly account: LocalAccount) {}

  static async fromKeyMaterial(opts: {
    label: string
    privateKey?: Hex
    kmsKeyArn?: string
  }): Promise<OperatorSigner> {
    if (opts.kmsKeyArn) {
      return new OperatorSigner(await createKmsAccount({ keyArn: opts.kmsKeyArn }))
    }
    if (opts.privateKey) {
      return new OperatorSigner(privateKeyToAccount(opts.privateKey))
    }
    throw new Error(`OperatorSigner[${opts.label}]: neither privateKey nor kmsKeyArn set`)
  }

  get address(): Address {
    return this.account.address
  }

  /**
   * Uncompressed secp256k1 key (0x04 || x || y). ClaimFPC pins the domain owner's key in its
   * immutable config and verifies NameClaim signatures against it in-circuit, so an address
   * isn't enough. Both backends carry it (privateKeyToAccount derives it; the KMS account reads
   * it from `GetPublicKey`).
   */
  get publicKey(): Hex {
    return this.account.publicKey
  }

  /** The underlying viem account — for building the bundler's wallet client. */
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
