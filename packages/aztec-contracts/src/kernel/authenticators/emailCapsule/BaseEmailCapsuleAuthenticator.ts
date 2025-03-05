import { AztecAddress, Fr } from "@aztec/circuits.js"
import { AuthWitness } from "@aztec/circuit-types"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { EmailCapsuleAuthenticatorInterface } from "./interfaces.js"
import { KernelAccountWalletWithKey } from "../../KernelAccountWalletWithKey.js"

export abstract class BaseEmailCapsuleAuthenticator implements EmailCapsuleAuthenticatorInterface {
  constructor(protected address: AztecAddress, protected addingEmail: boolean = false) {}

  abstract getAuthKey(): any
  abstract getAuthType(): number
  abstract createAuthWit(messageHash: Fr): Promise<AuthWitness>
  abstract rotate(wallet: KernelAccountWalletWithKey, authKey: any): Promise<void>
  abstract uninstall(): void
  abstract getDeploymentArgs(): Promise<[AztecAddress, Fr[], boolean]>
  abstract addCapsuleData(
    wallet: any,
    emailRegistryAddress: AztecAddress,
    jwt: JwtInput,
  ): Promise<void>

  getAddress(): AztecAddress {
    return this.address
  }
}
