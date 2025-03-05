import { CompleteAddress, NodeInfo, TxExecutionRequest } from "@aztec/aztec.js"
import { AuthWitness } from "@aztec/circuit-types"
import { Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/circuits.js"

import { KernelEmailCapsuleAuthWitnessProviderInterface } from "./KernelEmailCapsuleContractClass.js"
import { EmailCapsuleAuthenticatorInterface } from "./interfaces.js"

/**
 * Interface for KernelAccountWithEmailCapsule
 */
export interface KernelAccountWithEmailCapsuleInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthWitnessProvider(): KernelEmailCapsuleAuthWitnessProviderInterface
  getCompleteAddress(): CompleteAddress
  getAddress(): AztecAddress
  getChainId(): Fr
  getVersion(): Fr
  createTxExecutionRequest(execution: any): Promise<TxExecutionRequest>
}

/**
 * Implementation of a Kernel Account with Email Capsule authentication
 */
export class KernelAccountWithEmailCapsule implements KernelAccountWithEmailCapsuleInterface {
  private chainId: Fr
  private version: Fr
  private authWitnessProvider: KernelEmailCapsuleAuthWitnessProviderInterface

  constructor(
    authenticator: EmailCapsuleAuthenticatorInterface,
    private address: CompleteAddress,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "protocolVersion">,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.protocolVersion)
    this.authWitnessProvider = {
      createAuthWit: (messageHash: Fr) => authenticator.createAuthWit(messageHash),
      getAuthType: () => authenticator.getAuthType(),
      getDeploymentArgs: () => authenticator.getDeploymentArgs(),
      getAddress: () => authenticator.getAddress(),
      getAuthenticator: () => authenticator,
      setAuthenticator: (newAuthenticator: EmailCapsuleAuthenticatorInterface) => {
        throw new Error("Not implemented")
      },
    }
  }

  async createTxExecutionRequest(execution: any): Promise<TxExecutionRequest> {
    throw new Error("Not implemented")
  }

  async createAuthWit(messageHash: Fr): Promise<AuthWitness> {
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
