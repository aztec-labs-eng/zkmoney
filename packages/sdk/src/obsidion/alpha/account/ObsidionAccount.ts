import type { Account } from "@aztec-labs/aztec.js/account"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import type { GasSettings } from "@aztec-labs/stdlib/gas"
import {
  ObsidionAccountEntrypoint,
  type AlphaEntrypointOptions,
} from "./ObsidionAccountEntrypoint.js"
import { type Fq, Fr } from "@aztec-labs/aztec.js/fields"
import { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import type {
  CompleteAddress,
  NodeInfo,
  ContractInstanceWithAddress,
} from "@aztec-labs/stdlib/contract"
import type { TxExecutionRequest } from "@aztec-labs/stdlib/tx"
import type { AlphaAuthProvider } from "../auth/AlphaAuthProvider.js"
import type { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js"
import type { AlphaPasskeySet } from "./alphaPasskeySet.js"
import {
  type CallIntent,
  computeAuthWitMessageHash,
  type IntentInnerHash,
} from "@aztec-labs/aztec.js/authorization"
import type { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import { MAX_WITNESS_LEN } from "../../../utils/constants.js"

export class ObsidionAccount implements Account {
  private entrypoint: ObsidionAccountEntrypoint
  private currentAuthProvider: AlphaAuthProvider
  private chainId: Fr
  private version: Fr

  constructor(
    private completeAddress: CompleteAddress,
    private manager: ObsidionAccountContractManager,
    authProvider: AlphaAuthProvider,
    nodeInfo: Pick<NodeInfo, "l1ChainId" | "rollupVersion">,
  ) {
    this.chainId = new Fr(nodeInfo.l1ChainId)
    this.version = new Fr(nodeInfo.rollupVersion)
    this.currentAuthProvider = authProvider

    this.entrypoint = new ObsidionAccountEntrypoint(
      completeAddress.address,
      this.currentAuthProvider,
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

  async getTaggingPublicKey() {
    return await this.manager.getMasterTaggingPublicKey()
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

  public async createTxExecutionRequest(
    exec: ExecutionPayload,
    gasSettings: GasSettings,
    chainInfo: ChainInfo,
    options: AlphaEntrypointOptions,
  ): Promise<TxExecutionRequest> {
    await this.manager.ensureContractRegistered()
    return this.entrypoint.createTxExecutionRequest(exec, gasSettings, chainInfo, options)
  }

  async createAuthWit(
    messageHashOrIntent: Fr | Buffer | CallIntent | IntentInnerHash,
  ): Promise<AuthWitness> {
    if (Buffer.isBuffer(messageHashOrIntent) || messageHashOrIntent instanceof Fr) {
      throw new Error(
        "ObsidionAccount.createAuthWit: raw-hash input not supported. The alpha account's auth model authorizes intents via stored intent hashes, not signed witness bytes. Pass a CallIntent or IntentInnerHash, or sign the hash through a different surface.",
      )
    }

    const messageHash = await this.getMessageHash(messageHashOrIntent)
    return new AuthWitness(messageHash, new Array(MAX_WITNESS_LEN).fill(Fr.ZERO))
  }

  private getMessageHash(intent: IntentInnerHash | CallIntent): Promise<Fr> {
    const chainId = this.getChainId()
    const version = this.getVersion()
    return computeAuthWitMessageHash(intent, { chainId, version })
  }

  public getAuthProvider(): AlphaAuthProvider {
    return this.currentAuthProvider
  }

  public async getPasskeySet(): Promise<AlphaPasskeySet> {
    return this.manager.getPasskeySet()
  }

  public register(): Promise<void> {
    return this.manager.register()
  }

  public async getContractInstance(): Promise<ContractInstanceWithAddress> {
    return this.manager.getContractInstance()
  }

  public makeSpendMetadataResolver() {
    return this.manager.makeSpendMetadataResolver()
  }

  public makeDepositSpendMetadataResolver() {
    return this.manager.makeDepositSpendMetadataResolver()
  }

  public setAuthProvider(authProvider: AlphaAuthProvider): void {
    this.currentAuthProvider = authProvider
    this.entrypoint.setAuthProvider(authProvider)
  }
}
