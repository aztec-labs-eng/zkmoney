import { KernelAuthWitnessProviderInterface } from "./KernelAccountContractClass.js"
import { KernelAuthWitnessProvider } from "./KernelAuthWitnessProvider.js"
import { AccountInterface } from "@aztec/aztec.js/account"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { KernelAccountEntrypoint } from "./KernelAccountEntrypoint.js"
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
import { JwtInput } from "../email/utils.js"

export interface KernelAccountInterface extends AccountInterface, EntrypointInterface {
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
  private emailRegistryAddress?: AztecAddress
  private jwt?: JwtInput

  constructor(
    authenticator: KernelAuthenticatorInterface,
    private address: CompleteAddress,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "protocolVersion">,
    emailRegistryAddress?: AztecAddress,
    jwt?: JwtInput,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    // this.version = new Fr(nodeInfo.protocolVersion)
    this.version = Fr.ONE

    // wrapper for the authenticator
    this.authWitnessProvider = new KernelAuthWitnessProvider(authenticator)

    this.emailRegistryAddress = emailRegistryAddress
    this.jwt = jwt

    this.entrypoint = new KernelAccountEntrypoint(
      address.address,
      this.authWitnessProvider,
      nodeInfo.l1ChainId,
      nodeInfo.protocolVersion,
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