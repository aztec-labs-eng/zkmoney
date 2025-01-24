import { type EntrypointInterface, type ExecutionRequestInit } from "@aztec/aztec.js/entrypoint"
import { AuthWitness, type TxExecutionRequest } from "@aztec/circuit-types"
import { type AztecAddress, type CompleteAddress, Fr, NodeInfo } from "@aztec/circuits.js"
import { DefaultAccountEntrypoint } from "@aztec/entrypoints/account"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContractClass.js"
import { KernelAuthWitnessProvider } from "./KernelAuthWitnessProvider.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { AuthType } from "./utils/constants.js"

export interface KernelAccountInterface extends AccountInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getSigningType(): number
  getAuthWitnessProvider(): KernelAuthWitnessProviderInterface
}

/**
 * Default implementation for an account interface. Requires that the account uses the default
 * entrypoint signature, which accept an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */

export class KernelAccount implements KernelAccountInterface {
  private entrypoint: EntrypointInterface
  private chainId: Fr
  private version: Fr
  private authWitnessProvider: KernelAuthWitnessProviderInterface

  constructor(
    authenticator: KernelAuthenticatorInterface,
    private address: CompleteAddress,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "protocolVersion">,
    // authType: AuthType = AuthType.NULL,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.protocolVersion)

    // wrapper for the authenticator
    // this.authWitnessProvider = new KernelAuthWitnessProvider(authenticator, authType)
    this.authWitnessProvider = new KernelAuthWitnessProvider(authenticator)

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

  getSigningType() {
    return this.authWitnessProvider.getSigningType()
  }

  getAuthWitnessProvider() {
    return this.authWitnessProvider
  }
}
