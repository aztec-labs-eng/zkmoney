import { Fr } from "@aztec/foundation/fields"
import {
  AuthWitness,
  AuthWitnessProvider,
  AztecAddress,
  AztecNode,
  Contract,
  ContractArtifact,
  FunctionCall,
  SendMethodOptions,
  Wallet,
} from "@aztec/aztec.js"
import { AUTH_TYPE } from "../../utils/types.js"
import { ObsidionAccountWalletWithKey } from "../ObsidionAccountWalletWithKey.js"

export interface ObsidionAuthenticatorInterface extends AuthWitnessProvider {
  getAddress(): AztecAddress
  getAuthKey(): any
  getAuthType(): AUTH_TYPE
  getPubkeys(): Promise<Buffer>
  // getContractArtifact(): Promise<ContractArtifact>
  getInstallKeys(): Promise<Fr[]>
  getIsInitialPubkeys(aztecNode: AztecNode, args: Fr[]): Promise<boolean>
  // getDeploymentFunctionAndArgs(): Promise<{
  //   /** The name of the function used to deploy the contract */
  //   constructorName: string
  //   /** The args to the function used to deploy the contract */
  //   constructorArgs: any[]
  // }>
  getSalt(): Promise<Fr>
  // rotate(
  //   wallet: ObsidionAccountWalletWithKey,
  //   authKey: any,
  //   options?: SendMethodOptions,
  // ): Promise<void>
  rotate(authKey: any): void
  uninstall(): void
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
}
