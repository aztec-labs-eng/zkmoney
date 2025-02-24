import { type EntrypointInterface, type ExecutionRequestInit } from "@aztec/aztec.js/entrypoint"
import { AuthWitness, type TxExecutionRequest } from "@aztec/circuit-types"
import { AztecAddress, type CompleteAddress, Fr, NodeInfo } from "@aztec/circuits.js"
import { DefaultAccountEntrypoint } from "@aztec/entrypoints/account"
import { KernelEmailAuthWitnessProviderInterface } from "./KernelEmailContractClass.js"
import { KernelEmailAuthWitnessProvider } from "./KernelEmailAuthWitnessProvider.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { JwtInput } from "../../../email/emailRegistrytest.js"
import { EmailAuthenticatorInterface } from "./interfaces.js"
import { string } from "zod"

export interface KernelAccountInterface extends AccountInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthWitnessProvider(): KernelEmailAuthWitnessProviderInterface
}

/**
 * Default implementation for an account interface. Requires that the account uses the default
 * entrypoint signature, which accept an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */

export class KernelAccountWithEmail implements KernelAccountInterface {
  private entrypoint: EntrypointInterface
  private chainId: Fr
  private version: Fr
  private authWitnessProvider: KernelEmailAuthWitnessProviderInterface
  private emailRegistryAddress: AztecAddress
  private hasEmail: boolean
  private jwt: JwtInput

  constructor(
    authenticator: EmailAuthenticatorInterface,
    private address: CompleteAddress,
    addingEmail: boolean,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "protocolVersion">,
    emailRegistryAddress?: AztecAddress,
    jwt?: JwtInput,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.protocolVersion)
    this.hasEmail = addingEmail
    this.emailRegistryAddress = emailRegistryAddress || AztecAddress.fromString("")
    this.jwt = jwt!

    // wrapper for the authenticator
    this.authWitnessProvider = new KernelEmailAuthWitnessProvider(authenticator)

    this.entrypoint = new DefaultAccountEntrypoint(
      address.address,
      this.authWitnessProvider,
      nodeInfo.l1ChainId,
      nodeInfo.protocolVersion,
    )
  }

  createTxExecutionRequest(execution: ExecutionRequestInit): Promise<TxExecutionRequest> {
    return this.entrypoint.createTxExecutionRequest(execution)
  }

  createAuthWit(messageHash: Fr): Promise<AuthWitness> {
    return this.authWitnessProvider.createAuthWit(messageHash)
  }

  getCompleteAddress(): CompleteAddress {
    return this.address
  }

  getAddress(): AztecAddress {
    return this.address.address
  }

  getChainId(): Fr {
    return this.chainId
  }

  getVersion(): Fr {
    return this.version
  }

  getAuthWitnessProvider() {
    return this.authWitnessProvider
  }
}
