import { Fr, AuthWitness, AuthWitnessProvider, AztecAddress, AztecNode } from "@aztec/aztec.js"
import { AUTH_TYPE } from "../../utils/types.js"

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
