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

  get publicKey(): Hex {
    return this.account.publicKey
  }

  get localAccount(): LocalAccount {
    return this.account
  }

  signTypedData(typedData: SignTypedDataArg): Promise<Hex> {
    return this.account.signTypedData(typedData)
  }

  signMessage(raw: Hex): Promise<Hex> {
    return this.account.signMessage({ message: { raw } })
  }
}
