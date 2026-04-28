import { Account } from "@aztec/aztec.js/account"
import { ChainInfo } from "@aztec/entrypoints/interfaces"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  ObsidionAccountEntrypoint,
  AlphaEntrypointOptions,
  AlphaSetupParams,
} from "./ObsidionAccountEntrypoint.js"
import { Fq, Fr } from "@aztec/aztec.js/fields"
import { AuthWitness } from "@aztec/stdlib/auth-witness"
import { CompleteAddress, NodeInfo, type ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { TxExecutionRequest } from "@aztec/stdlib/tx"
import { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js"
import { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js"
import {
  CallIntent,
  computeAuthWitMessageHash,
  IntentInnerHash,
} from "@aztec/aztec.js/authorization"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { AztecAddress } from "@aztec/stdlib/aztec-address"

export type InitializationChecker = (address: AztecAddress) => Promise<boolean>

/**
 * Alpha account implementation.
 * Non-modular: no module dispatch, no recovery, no delegation.
 * Signature verification is inline in the contract.
 */
export class ObsidionAccount implements Account {
  private entrypoint: ObsidionAccountEntrypoint
  private currentAuthProvider: AlphaAuthProvider
  private chainId: Fr
  private version: Fr
  private isInitializedCache: boolean | null = null

  constructor(
    private completeAddress: CompleteAddress,
    private manager: ObsidionAccountContractManager,
    authProvider: AlphaAuthProvider,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">,
    private checkInitialized?: InitializationChecker,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.rollupVersion)
    this.currentAuthProvider = authProvider

    this.entrypoint = new ObsidionAccountEntrypoint(
      completeAddress.address,
      this.currentAuthProvider,
      nodeInfo.l1ChainId,
      nodeInfo.rollupVersion,
    )
  }

  getChainId(): Fr {
    return this.chainId
  }

  getVersion(): Fr {
    return this.version
  }

  async getEncryptionSecret(): Promise<Fq> {
    return await this.manager.getEncryptionSecret()
  }

  public getCompleteAddress() {
    return this.completeAddress
  }

  public getAddress() {
    return this.completeAddress.address
  }

  wrapExecutionPayload(
    exec: ExecutionPayload,
    chainInfo: ChainInfo,
    options?: any,
  ): Promise<ExecutionPayload> {
    return this.entrypoint.wrapExecutionPayload(exec, chainInfo, options)
  }

  public async getIsInitialized(): Promise<boolean> {
    if (this.isInitializedCache === true) {
      return true
    }

    if (this.checkInitialized) {
      this.isInitializedCache = await this.checkInitialized(this.getAddress())
      return this.isInitializedCache
    }

    return this.isInitializedCache ?? false
  }

  public createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    chainInfo: ChainInfo,
    options: AlphaEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    return (async () => {
      await this.manager.ensureContractRegistered()

      const isInitialized = await this.getIsInitialized()
      const isSetup = !isInitialized

      let setupParams: AlphaSetupParams | undefined
      if (isSetup) {
        const [pubkeyX, pubkeyY] = await this.currentAuthProvider.getPubkeys()
        setupParams = { pubkeyX, pubkeyY }
      }

      return this.entrypoint.createTxExecutionRequest(exec, gasSettings, chainInfo, {
        ...options,
        isSetup,
        setupParams,
      })
    })()
  }

  async createAuthWit(
    messageHashOrIntent: Fr | Buffer | CallIntent | IntentInnerHash,
  ): Promise<AuthWitness> {
    let messageHash: Fr
    if (Buffer.isBuffer(messageHashOrIntent)) {
      messageHash = Fr.fromBuffer(messageHashOrIntent)
    } else if (messageHashOrIntent instanceof Fr) {
      messageHash = messageHashOrIntent
    } else {
      messageHash = await this.getMessageHash(messageHashOrIntent)
    }

    return this.currentAuthProvider.createAuthWit(messageHash)
  }

  private getMessageHash(intent: IntentInnerHash | CallIntent): Promise<Fr> {
    const chainId = this.getChainId()
    const version = this.getVersion()
    return computeAuthWitMessageHash(intent, { chainId, version })
  }

  public getAuthProvider(): AlphaAuthProvider {
    return this.currentAuthProvider
  }

  public async getContractInstance(): Promise<ContractInstanceWithAddress> {
    return this.manager.getContractInstance()
  }

  public setAuthProvider(authProvider: AlphaAuthProvider): void {
    this.currentAuthProvider = authProvider
    this.entrypoint.setAuthProvider(authProvider)
  }
}
