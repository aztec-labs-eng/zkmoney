import { type EntrypointInterface, type ExecutionRequestInit } from "@aztec/aztec.js/entrypoint"
import { AuthWitness, type TxExecutionRequest } from "@aztec/circuit-types"
import { type AztecAddress, type CompleteAddress, Fr, NodeInfo } from "@aztec/circuits.js"
import { DefaultAccountEntrypoint } from "@aztec/entrypoints/account"
import { KernelAuthWitnessProviderInterface } from "./KernelAccountContract.js"
import { KernelAuthWitnessProvider } from "./KernelAuthWitnessProvider.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"

export interface KernelAccountInterface extends AccountInterface {
  createAuthWit(messageHash: Fr): Promise<AuthWitness>
  getSigningType(): number
  getAuthenticator(): KernelAuthWitnessProviderInterface
  setInitialized(): void
  switchAuthenticator(authenticator: KernelAuthenticatorInterface): void
}

/**
 * Default implementation for an account interface. Requires that the account uses the default
 * entrypoint signature, which accept an AppPayload and a FeePayload as defined in noir-libs/aztec-noir/src/entrypoint module
 */

// TODO 1: replace entrypoint with one that implements 2D nonce
// TODO 2: add get nonce method
export class KernelAccount implements KernelAccountInterface {
  private entrypoint: EntrypointInterface
  private chainId: Fr
  private version: Fr
  private authWitnessProvider: KernelAuthWitnessProviderInterface

  constructor(
    authWitnessProvider: KernelAuthenticatorInterface,
    private address: CompleteAddress,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "protocolVersion">,
    secretKey: Fr,
    isInitialized: boolean = true,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.protocolVersion)

    // wrapper for the authenticator
    this.authWitnessProvider = new KernelAuthWitnessProvider(
      authWitnessProvider,
      secretKey,
      this.chainId,
      this.version,
      isInitialized,
    )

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

  getAuthenticator() {
    return this.authWitnessProvider
  }

  setInitialized() {
    this.authWitnessProvider.setInitialized()
  }

  switchAuthenticator(authenticator: KernelAuthenticatorInterface) {
    this.authWitnessProvider.switchAuthenticator(authenticator)
  }
}
