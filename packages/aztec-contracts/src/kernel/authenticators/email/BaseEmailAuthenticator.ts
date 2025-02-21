import { AztecAddress, Fr } from "@aztec/circuits.js"
import { AuthWitness } from "@aztec/circuit-types"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"
import { KernelAccountWalletWithKey } from "../../KernelAccountWalletWithKey.js"

export abstract class BaseEmailAuthenticator implements EmailAuthenticatorInterface {
  constructor(
    protected address: AztecAddress,
    protected addingEmail: boolean = false,
    protected emailRegistryAddress?: AztecAddress,
    protected jwt?: JwtInput,
  ) {}

  abstract getAuthKey(): any
  abstract getAuthType(): number
  abstract createAuthWit(messageHash: Fr): Promise<AuthWitness>
  abstract rotate(wallet: KernelAccountWalletWithKey, authKey: any): Promise<void>
  abstract uninstall(): void
  abstract getDeploymentArgs(): Promise<[AztecAddress, Fr[], boolean, AztecAddress, JwtInput]>

  getAddress(): AztecAddress {
    return this.address
  }
}
