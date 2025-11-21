import { EntrypointInterface } from "@aztec/entrypoints/interfaces"
import { AccountInterface } from "@aztec/aztec.js/account"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionAuthWitnessProviderInterface } from "./ObsidionAccountContractClass.js"
import { ObsidionAuthWitnessProvider } from "./ObsidionAuthWitnessProvider.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ObsidionAccountEntrypoint } from "./ObsidionAccountEntrypoint.js"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { CompleteAddress, NodeInfo } from "@aztec/stdlib/contract"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export interface ObsidionAccountInterface extends AccountInterface, EntrypointInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthWitnessProvider(): ObsidionAuthWitnessProviderInterface
}

export interface ObsidionAccountOptions {
  deployPayloadPromise?: Promise<ExecutionPayload>
  accountClassId?: Fr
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
    options?: ObsidionAccountOptions,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.rollupVersion)

    // wrapper for the authenticator
    this.authWitnessProvider = new ObsidionAuthWitnessProvider(
      authenticator,
      options?.accountClassId,
    )

    this.entrypoint = new ObsidionAccountEntrypoint(
      address.address,
      this.authWitnessProvider,
      nodeInfo.l1ChainId,
      nodeInfo.rollupVersion,
      options?.deployPayloadPromise,
    )
  }

  createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    options: DefaultAccountEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    return this.entrypoint.createTxExecutionRequest(exec, gasSettings, options)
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
