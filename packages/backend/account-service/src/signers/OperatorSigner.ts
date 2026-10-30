/**
 * OperatorSigner — KMS-or-privkey signing for the domainOwner key (plan §4.7).
 * Mirrors ens-gateway's SigningService: a raw private key in dev/IS_TEST_MODE,
 * AWS KMS in staging/prod.
 *
 * The KMS path (createKmsAccount, secp256k1 KMS -> viem LocalAccount) fetches
 * the public key at construction, so fromKeyMaterial is async.
 */

import { privateKeyToAccount } from "viem/accounts"
import type { Address, Hex, LocalAccount } from "viem"
import {
  createKmsAccount,
  type KmsAccountConfig,
} from "@obsidion/service-runtime/signers/kmsAccount"

type SignTypedDataArg = Parameters<LocalAccount["signTypedData"]>[0]

export class OperatorSigner {
  private constructor(private readonly account: LocalAccount) {}

  static async fromKeyMaterial(opts: {
    label: string
    privateKey?: Hex
    kmsKeyArn?: string
    kmsClient?: KmsAccountConfig["client"]
  }): Promise<OperatorSigner> {
    if (opts.kmsKeyArn) {
      return new OperatorSigner(
        await createKmsAccount({ keyArn: opts.kmsKeyArn, client: opts.kmsClient }),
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

  /**
   * Uncompressed secp256k1 key (0x04 || x || y). ClaimFPC pins the domain owner's key in its
   * immutable config and verifies NameClaim signatures against it in-circuit, so an address
   * isn't enough. Both backends carry it (privateKeyToAccount derives it; the KMS account reads
   * it from `GetPublicKey`).
   */
  get publicKey(): Hex {
    return this.account.publicKey
  }

  /** The underlying viem account — for building a wallet client around this signer. */
  get localAccount(): LocalAccount {
    return this.account
  }

  signTypedData(typedData: SignTypedDataArg): Promise<Hex> {
    return this.account.signTypedData(typedData)
  }

  /** EIP-191 personal-message signature over a raw 32-byte hash. */
  signMessage(raw: Hex): Promise<Hex> {
    return this.account.signMessage({ message: { raw } })
  }
}
