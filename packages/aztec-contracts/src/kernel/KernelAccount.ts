import { type ExecutionRequestInit } from "@aztec/aztec.js/entrypoint"
import { AuthWitness, type TxExecutionRequest } from "@aztec/circuit-types"
import { type AztecAddress, type CompleteAddress, Fr, NodeInfo } from "@aztec/circuits.js"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContractClass.js"
import { KernelAuthWitnessProvider } from "./KernelAuthWitnessProvider.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import {
  KernelAccountEntrypoint,
  KernelAccountEntrypointInterface,
} from "./KernelAccountEntrypoint.js"

export interface KernelAccountInterface extends AccountInterface, KernelAccountEntrypointInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthWitnessProvider(): KernelAuthWitnessProviderInterface
}

/**
 * Default implementation for an account interface. Requires that the account uses the default
 * entrypoint signature, which accept an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */

export class KernelAccount implements KernelAccountInterface {
  private entrypoint: KernelAccountEntrypoint
  private chainId: Fr
  private version: Fr
  private authWitnessProvider: KernelAuthWitnessProviderInterface

  constructor(
    authenticator: KernelAuthenticatorInterface,
    private address: CompleteAddress,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "protocolVersion">,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.protocolVersion)

    // wrapper for the authenticator
    this.authWitnessProvider = new KernelAuthWitnessProvider(authenticator)

    this.entrypoint = new KernelAccountEntrypoint(
      address.address,
      this.authWitnessProvider,
      nodeInfo.l1ChainId,
      nodeInfo.protocolVersion,
    )
  }

  createTxExecutionRequest(execution: ExecutionRequestInit): Promise<TxExecutionRequest> {
    return this.entrypoint.createTxExecutionRequest(execution)
  }

  createTxExecutionRequestReturnPayloadHashes(
    execution: ExecutionRequestInit,
  ): Promise<{ txRequest: TxExecutionRequest; appPayloadHash: Fr; feePayloadHash: Fr }> {
    return this.entrypoint.createTxExecutionRequestReturnPayloadHashes(execution)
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
