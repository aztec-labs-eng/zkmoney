import { ObsidionAuthWitnessProviderInterface } from "./ObsidionAccountContractClass.js"
import { ObsidionAuthWitnessProvider } from "./ObsidionAuthWitnessProvider.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ObsidionAccountEntrypoint } from "./ObsidionAccountEntrypoint.js"
import { Fr } from "@aztec/foundation/fields"
import {
  AuthWitness,
  NodeInfo,
  CompleteAddress,
  TxExecutionRequest,
  AztecAddress,
} from "@aztec/aztec.js"
import { EntrypointInterface, FeeOptions, TxExecutionOptions } from "@aztec/entrypoints/interfaces"
import { ExecutionPayload } from "@aztec/entrypoints/payload"

export interface ObsidionAccountInterface extends AccountInterface, EntrypointInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthWitnessProvider(): ObsidionAuthWitnessProviderInterface
}

/**
 * Default implementation for an account interface. Requires that the account uses the default
 * entrypoint signature, which accept an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */

export class ObsidionAccount implements ObsidionAccountInterface {
  private entrypoint: ObsidionAccountEntrypoint
  private chainId: Fr
  private version: Fr
  private authWitnessProvider: ObsidionAuthWitnessProviderInterface

  constructor(
    authenticator: ObsidionAuthenticatorInterface,
    private address: CompleteAddress,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">,
    accountClassId?: Fr,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.rollupVersion)

    // wrapper for the authenticator
    this.authWitnessProvider = new ObsidionAuthWitnessProvider(authenticator, accountClassId)

    this.entrypoint = new ObsidionAccountEntrypoint(
      address.address,
      this.authWitnessProvider,
      nodeInfo.l1ChainId,
      nodeInfo.rollupVersion,
    )
  }

  createTxExecutionRequest(
    execution: ExecutionPayload,
    fee: FeeOptions,
    options: TxExecutionOptions,
  ): Promise<TxExecutionRequest> {
    return this.entrypoint.createTxExecutionRequest(execution, fee, options)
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
