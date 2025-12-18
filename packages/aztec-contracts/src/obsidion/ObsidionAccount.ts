import { EntrypointInterface } from "@aztec/entrypoints/interfaces"
import { AccountInterface } from "@aztec/aztec.js/account"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionAuthenticatorInterface } from "./authenticators/interfaces.js"
import { ObsidionAccountEntrypoint } from "./ObsidionAccountEntrypoint.js"
import { Fr } from "@aztec/foundation/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { CompleteAddress, NodeInfo } from "@aztec/stdlib/contract"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export interface IObsidionAccountInterface extends AccountInterface, EntrypointInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getAuthenticator(): ObsidionAuthenticatorInterface
  setAuthenticator(authenticator: ObsidionAuthenticatorInterface): void
}

/**
 * Default implementation for an account interface. Requires that the account uses the default
 * entrypoint signature, which accept an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */
export class ObsidionAccountInterface implements IObsidionAccountInterface {
  private entrypoint: ObsidionAccountEntrypoint
  private chainId: Fr
  private version: Fr

  constructor(
    private authenticator: ObsidionAuthenticatorInterface,
    private address: CompleteAddress,
    private nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.rollupVersion)

    this.entrypoint = new ObsidionAccountEntrypoint(
      address.address,
      this.authenticator,
      nodeInfo.l1ChainId,
      nodeInfo.rollupVersion,
    )
  }

  /**
   * Update the authenticator and recreate the entrypoint.
   * This is called when switching authenticators to ensure the entrypoint
   * uses the new authenticator's lazy validation state.
   */
  setAuthenticator(authenticator: ObsidionAuthenticatorInterface): void {
    this.authenticator = authenticator
    // Recreate the entrypoint with the new authenticator
    this.entrypoint = new ObsidionAccountEntrypoint(
      this.address.address,
      this.authenticator,
      this.nodeInfo.l1ChainId,
      this.nodeInfo.rollupVersion,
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
    return this.authenticator.createAuthWit(messageHash)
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

  getAuthenticator(): ObsidionAuthenticatorInterface {
    return this.authenticator
  }
}
