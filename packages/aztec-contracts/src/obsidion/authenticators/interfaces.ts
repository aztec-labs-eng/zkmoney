import { AUTH_TYPE } from "../../utils/types.js"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { AuthWitnessProvider } from "@aztec/entrypoints/interfaces"

export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getPubkeys(): Promise<Buffer>
  getInstallKeys(): Promise<Fr[]>
  getIsInitialPubkeys(aztecNode: AztecNode, args: Fr[]): Promise<boolean>
  getSalt(): Promise<Fr>
  rotate(authKey: any): void
  uninstall(): void
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
