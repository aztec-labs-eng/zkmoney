import {
  BaseWallet,
  buildMergedSimulationResult,
  extractOptimizablePublicStaticCalls,
  simulateViaNode,
  type FeeOptions,
} from "@aztec-labs/wallet-sdk/base-wallet"
import {
  type ContractService,
  DEFAULT_CONTRACTS,
  getSimulatedAlphaAccountArtifact,
  type ContractName,
} from "@obsidion/contracts"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import {
  SimulationOverrides,
  TxStatus,
  type ContractOverrides,
  type TxHash,
  type TxReceipt,
} from "@aztec-labs/stdlib/tx"
import { StubAlphaAuthProvider } from "./alpha/auth/StubAlphaAuthProvider.js"
import { ObsidionAccountEntrypoint } from "./alpha/account/ObsidionAccountEntrypoint.js"
import { BaseAccount } from "@aztec-labs/aztec.js/account"
import {
  createStubSchnorrAccount,
  getStubSchnorrAccountContractArtifact,
} from "@aztec-labs/accounts/schnorr/stub/lazy"
import {
  createStubEcdsaAccount,
  getStubEcdsaAccountContractArtifact,
} from "@aztec-labs/accounts/ecdsa/stub/lazy"
import { getPXEConfig, type PXEConfig } from "@aztec-labs/pxe/config"
import { WASMSimulator } from "@aztec-labs/simulator/client"
import {
  createPXE as createPXELazy,
  type NotesFilter,
  type PXE,
  type PXECreationOptions,
} from "@aztec-labs/pxe/client/lazy"
import type { NoteDao } from "@aztec-labs/stdlib/note"
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
import {
  ObsidionAccountContractManager,
  type AlphaContractManagerOptions,
} from "./alpha/account/ObsidionAccountContractManager.js"
import { alphaPasskeySet } from "./alpha/account/alphaPasskeySet.js"
import { nodeRefusal } from "./TxRejectedError.js"
import { sponsorshipRefusal } from "./sponsorshipRefusal.js"
import { AnchorGate } from "./anchorGate.js"
import type { AlphaAuthProvider } from "./alpha/auth/AlphaAuthProvider.js"
import {
  collectOffchainEffects,
  type ExecutionPayload,
  mergeExecutionPayloads,
  type TxExecutionRequest,
  type TxProfileResult,
  type UtilityExecutionResult,
} from "@aztec-labs/stdlib/tx"
import { CallAuthorizationRequest } from "@aztec-labs/aztec.js/authorization"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  type Aliased,
  TxSimulationResultWithAppOffset,
  type ExecuteUtilityOptions,
  type PrivateEvent,
  type PrivateEventFilter,
  type ProfileOptions,
} from "@aztec-labs/aztec.js/wallet"
import { type Account, NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type {
  SendInteractionOptions,
  SimulateInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import type { CompleteAddress } from "@aztec-labs/aztec.js/addresses"
import type { NodeInfo } from "@aztec-labs/stdlib/contract"
import type { ChainInfo } from "@aztec-labs/entrypoints/interfaces"
import type {
  ContractArtifact,
  FunctionCall,
  EventMetadataDefinition,
} from "@aztec-labs/stdlib/abi"
import { FEE_MULTIPLIER, getBlockBaseMaxFees } from "../utils/index.js"
import { DEFAULT_WAIT_OPTS } from "../utils/constants.js"
import {
  AccountFeePaymentMethodOptions,
  type DefaultAccountEntrypointOptions,
} from "@aztec-labs/entrypoints/account"
import { Gas, GasSettings } from "@aztec-labs/stdlib/gas"
import type { Hex } from "viem"
import {
  assertProvenGasWithinLimits,
  type FinalizedPayload,
  type PayloadFinalizer,
} from "./stagedExecution.js"
import { FeeUnavailableError } from "./FeeUnavailableError.js"
import { ProvingStage, type OriginalFlowKind, type TxKind } from "@obsidion/core/types"
import {
  proveTxWithProgress,
  readPerfLogFlag,
  readTimingBenchFlag,
} from "./proving-progress-helpers.js"
import { benchmarkRegistry } from "./benchmark/benchmarkRegistry.js"
import {
  benchNow,
  extractProveTimings,
  formatProveTxPerfLine,
} from "./benchmark/proveTimingExtract.js"
import { extractSimFunctions } from "./benchmark/simFunctionExtract.js"
import {
  type InteractionWaitOptions,
  NO_WAIT,
  type SendReturn,
  type WaitOpts,
  extractOffchainOutput,
} from "@aztec-labs/aztec.js/contracts"
import { getGasLimits } from "@aztec-labs/wallet-sdk/base-wallet"
import type { SendOptions } from "@aztec-labs/aztec.js/wallet"
import { createPace, type Pace } from "@obsidion/core/cadence"
import { bestEffort } from "@obsidion/core/errors"
import { serialTurns, type SendProgress, type SendTurns } from "./sendTurns.js"
import { waitForTx } from "../utils/waitForTx.js"
import { displayDebugLogs } from "@aztec-labs/pxe/client/lazy"
import { inspect } from "util"
import {
  InMemoryPendingTxStore,
  MAX_TX_LIFETIME_MS,
  type IPendingTxStore,
  type PendingTxRecord,
} from "./pending/index.js"
import { registerOxideTokenWithArtifact } from "@oxide/oxide-client/token_registration.js"
import type { OxideTokenImmutablesSource } from "../oxide/token/tokenRegistration.js"

export type CreateObsidionAccountWalletOptions = {
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

export interface FeePaymentOptions {
  gasSettings?: GasSettings
}

export type WalletChainInfo = Pick<NodeInfo, "l1ChainId" | "rollupVersion">

export interface ObsidionWalletOptions {
  pendingTxStore?: IPendingTxStore
  chainInfo?: WalletChainInfo
  pace?: Pick<Pace, "wait" | "mark">
  contractService?: ContractServiceFactory
  prover?: SendTurns
  tokenImmutables?: OxideTokenImmutablesSource
}

export type SendTxOptions<W extends InteractionWaitOptions> = SendOptions<W> & {
    operationId?: string
    kind?: OriginalFlowKind
    finalize?: PayloadFinalizer
    confirmGate?: Promise<unknown>
    onTxHash?: TxHashCallback
  }

export type ContractServiceFactory = (node: AztecNode, pxe: PXE) => ContractService

export type CreateWalletOptions = ObsidionWalletOptions & { networkId?: string }

export class SubmittedPendingRecordPersistError extends Error {
  override readonly name = "SubmittedPendingRecordPersistError"
  constructor(public readonly txHash: string, public override readonly cause: Error) {
    super(`Tx ${txHash} submitted but pending-record persist failed: ${cause.message}`)
  }
}

let _operationCounter = 0
const _nextOperationId = (kind: TxKind) => `${kind}_${++_operationCounter}_${Date.now()}`

export function nextOperationId(kind: TxKind): string {
  return _nextOperationId(kind)
}

export type AlphaAccountType = "alpha" | "schnorr" | "ecdsasecp256k1" | "ecdsasecp256r1"

export type TxHashCallback = (
  txHash: string,
  tx: { expiresAtMs: number; finalizationRequests?: Hex[] },
) => Promise<void>

export function txExpiresAtMs(kernelExpirationTimestamp?: bigint, now = Date.now()): number {
  const ceilingMs = now + MAX_TX_LIFETIME_MS
  if (kernelExpirationTimestamp === undefined || kernelExpirationTimestamp <= 0n) return ceilingMs
  const kernelMs = Number(kernelExpirationTimestamp) * 1000
  return Number.isFinite(kernelMs) && kernelMs > 0 ? Math.min(kernelMs, ceilingMs) : ceilingMs
}

export async function readNetworkId(
  node: AztecNode,
  opts?: { networkId?: string },
): Promise<string> {
  return opts?.networkId ?? (await node.getNodeInfo()).l1ContractAddresses.rollupAddress.toString()
}

const LAST_SEND_WAIT_CAP_MS = 5 * 60_000

const RECEIPT_RETRY_MS = 1_000

const FRESH = { fresh: true } as const

export class ObsidionWallet extends BaseWallet {
  public accounts: Map<string, Account> = new Map()
  public readonly defaultWaitOpts: WaitOpts = DEFAULT_WAIT_OPTS
  public accountTypes: Map<string, AlphaAccountType> = new Map()

  public readonly pendingTxStore: IPendingTxStore

  private readonly pinnedChainInfo: WalletChainInfo | undefined
  private readonly contractServiceFactory: ContractServiceFactory | undefined
  private builtContractService: ContractService | undefined

  public readonly pace: Pick<Pace, "wait" | "mark">
  private readonly prover: SendTurns
  public readonly tokenImmutables: OxideTokenImmutablesSource | undefined
  private readonly storedTokenImmutables = new Map<string, Promise<void>>()

  constructor(
    public pxe: PXE,
    public node: AztecNode,
    public readonly networkId: string,
    opts?: ObsidionWalletOptions,
  ) {
    super(pxe, node)
    this.pendingTxStore = opts?.pendingTxStore ?? new InMemoryPendingTxStore()
    this.pinnedChainInfo = opts?.chainInfo
    this.pace = opts?.pace ?? createPace()
    this.prover = opts?.prover ?? serialTurns()
    this.contractServiceFactory = opts?.contractService
    this.tokenImmutables = opts?.tokenImmutables
  }

  get contractService(): ContractService {
    if (!this.contractServiceFactory) throw new Error("This wallet has no contract service")
    return (this.builtContractService ??= this.contractServiceFactory(this.node, this.pxe))
  }

  async ensureTokenImmutablesStored(
    contractService: ContractService,
    token: AztecAddress,
    artifact?: ContractArtifact,
  ): Promise<void> {
    const source = this.tokenImmutables
    if (!source) return
    const key = token.toString()
    let stored = this.storedTokenImmutables.get(key)
    if (!stored) {
      const pending = (async () => {
        const tokenArtifact =
          artifact ??
          (await contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken, token, this))
        await registerOxideTokenWithArtifact(this, tokenArtifact, await source(token), token)
      })()
      this.storedTokenImmutables.set(key, pending)
      pending.catch(() => {
        if (this.storedTokenImmutables.get(key) === pending) this.storedTokenImmutables.delete(key)
      })
      stored = pending
    }
    await stored
  }

  override async getChainInfo(): Promise<ChainInfo> {
    if (!this.pinnedChainInfo) return super.getChainInfo()
    return {
      chainId: new Fr(this.pinnedChainInfo.l1ChainId),
      version: new Fr(this.pinnedChainInfo.rollupVersion),
    }
  }

  async sponsoredFeesAboveCap(maxFeePerGas: bigint): Promise<boolean> {
    const fees = await getBlockBaseMaxFees(this.node)
    return fees.feePerDaGas > maxFeePerGas || fees.feePerL2Gas > maxFeePerGas
  }

  async getNodeIdentity(): Promise<WalletChainInfo> {
    if (this.pinnedChainInfo) return this.pinnedChainInfo
    const { l1ChainId, rollupVersion } = await this.node.getNodeInfo()
    return { l1ChainId, rollupVersion }
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
    walletOpts?: CreateWalletOptions,
  ): Promise<ObsidionWallet> {
    const networkId = await readNetworkId(node, walletOpts)
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      ...overridePXEConfig,
      autoSync: false,
    })
    pxeConfig.dataDirectory ??= `pxe-${networkId}`

    const simulator = options.simulator ? undefined : new WASMSimulator()
    const [pxe] = await Promise.all([
      createPXELazy(node, pxeConfig, simulator ? { ...options, simulator } : options),
      simulator?.init(),
    ])
    return new ObsidionWallet(pxe, node, networkId, walletOpts)
  }

  static async createWithPXE(
    pxe: PXE,
    node: AztecNode,
    networkId: string,
    walletOpts?: ObsidionWalletOptions,
  ): Promise<ObsidionWallet> {
    return new ObsidionWallet(pxe, node, networkId, walletOpts)
  }

  protected addAccount(
    address: AztecAddress,
    account: Account,
    type: AlphaAccountType = "alpha",
  ): void {
    this.accounts.set(address.toString(), account)
    this.accountTypes.set(address.toString(), type)
  }

  protected async getAccountArtifact(): Promise<ContractArtifact> {
    return this.contractService.getArtifactForContract(this.getAccountContractName())
  }

  protected getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }

  protected async getContractManagerOptions(): Promise<AlphaContractManagerOptions> {
    return {
      artifact: await this.getAccountArtifact(),
      contractName: this.getAccountContractName(),
      pxe: this.pxe,
      contractService: this.contractService,
    }
  }

  async createObsidionAccount(
    masterSecretKey: Fr,
    authProvider: AlphaAuthProvider,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    options?.updateStatus?.(`Crafting account...`)
    return this.acquireAccount(masterSecretKey, authProvider, { register: true })
  }

  public async deriveAccountAddress(
    masterSecretKey: Fr,
    passkeys: readonly string[],
  ): Promise<AztecAddress> {
    const accountContractManager = await ObsidionAccountContractManager.create(
      masterSecretKey,
      await alphaPasskeySet(passkeys),
      await this.getContractManagerOptions(),
    )
    const completeAddress = await accountContractManager.getCompleteAddress()
    return completeAddress.address
  }

  public async getObsidionAccountWallet(
    masterSecretKey: Fr,
    authProvider: AlphaAuthProvider,
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccount> {
    return this.acquireAccount(masterSecretKey, authProvider, options)
  }

  private accountBuilds = new Map<string, Promise<ObsidionAccount>>()
  private signerSequences = new Map<string, number>()
  private requestSequence = 0

  private async acquireAccount(
    masterSecretKey: Fr,
    authProvider: AlphaAuthProvider,
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccount> {
    const sequence = ++this.requestSequence
    const cmOptions = await this.getContractManagerOptions()
    const passkeySet = await authProvider.getPasskeySet()
    const manager = options.completeAddress
      ? await ObsidionAccountContractManager.createFromCompleteAddress(
          masterSecretKey,
          passkeySet,
          options.completeAddress,
          cmOptions,
        )
      : await ObsidionAccountContractManager.create(masterSecretKey, passkeySet, cmOptions)
    const key = manager.address.toString()

    const existing = this.accounts.get(key)
    let build = this.accountBuilds.get(key)
    if (!build && existing instanceof ObsidionAccount) {
      build = Promise.resolve(existing)
    } else if (!build) {
      const started = (async () => {
        const obsidionAccount = new ObsidionAccount(
          await manager.getCompleteAddress(),
          manager,
          authProvider,
          await this.getNodeIdentity(),
        )
        if (options.register) await obsidionAccount.register()
        this.addAccount(manager.address, obsidionAccount)
        return obsidionAccount
      })().finally(() => {
        if (this.accountBuilds.get(key) === started) this.accountBuilds.delete(key)
      })
      this.accountBuilds.set(key, started)
      build = started
    }
    const account = await build
    if (options.register) await account.register()

    if (sequence > (this.signerSequences.get(key) ?? 0)) {
      this.signerSequences.set(key, sequence)
      if (account.getAuthProvider() !== authProvider) account.setAuthProvider(authProvider)
    } else if (account.getAuthProvider() !== authProvider) {
      throw new Error(`stale request for account ${key}: a newer request installed another signer`)
    }
    return account
  }

  async getDefaultSendOptions(
    _from: AztecAddress,
    _options?: FeePaymentOptions,
  ): Promise<SendInteractionOptions> {
    throw new FeeUnavailableError()
  }

  protected async getGasSettings(): Promise<GasSettings> {
    const maxFeesPerGas = (await getBlockBaseMaxFees(this.node)).mul(FEE_MULTIPLIER)
    const { txsLimits } = await this.node.getNodeInfo()
    const settings = GasSettings.fallback({
      maxFeesPerGas,
      gasLimits: Gas.from(txsLimits.gas),
    })
    return settings
  }

  public async getAccountFromAddress(address: AztecAddress): Promise<Account> {
    const account = this.accounts.get(address?.toString() ?? "")
    if (!account) {
      throw new Error(`Account not found in wallet for address: ${address}`)
    }
    return account
  }

  public async getAccounts(): Promise<Aliased<AztecAddress>[]> {
    return Array.from(this.accounts.values()).map((account) => ({
      alias: account.getAddress().toString(),
      item: account.getAddress(),
    }))
  }

  override async simulateTx(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
  ): Promise<TxSimulationResultWithAppOffset> {
    await this.anchored()
    return this.simulateTxAtAnchor(executionPayload, opts).catch((err: unknown) =>
      this.refusalOr(executionPayload, err),
    )
  }

  private async simulateTxAtAnchor(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
    forEstimation = false,
  ): Promise<TxSimulationResultWithAppOffset> {
    const feeOptions = await this.completeFeeOptions({
      from: opts.from,
      feePayer: executionPayload.feePayer,
      gasSettings: opts.fee?.gasSettings,
      forEstimation,
    })

    const { optimizableCalls, remainingCalls } =
      opts.from === NO_FROM
        ? { optimizableCalls: [], remainingCalls: executionPayload.calls }
        : extractOptimizablePublicStaticCalls(executionPayload)
    const remainingPayload: ExecutionPayload = {
      ...executionPayload,
      calls: remainingCalls,
    }

    const chainInfo = await this.getChainInfo()
    let blockHeader
    try {
      blockHeader = await this.pxe.getSyncedBlockHeader()
    } catch {
      blockHeader = (await this.node.getBlockData("latest"))?.header
    }
    if (!blockHeader) {
      throw new Error("Could not resolve a block header for simulation")
    }

    const [optimizedResults, normalResult] = await Promise.all([
      optimizableCalls.length > 0
        ? simulateViaNode(
            this.node,
            optimizableCalls,
            opts.from as AztecAddress,
            chainInfo,
            feeOptions.gasSettings,
            blockHeader,
            opts.skipFeeEnforcement ?? true,
            this.getContractName.bind(this),
          )
        : Promise.resolve([]),
      remainingCalls.length > 0
        ? opts.from === NO_FROM
          ?
            this.simulateViaEntrypoint(remainingPayload, {
              from: opts.from,
              feeOptions,
              additionalScopes: opts.additionalScopes,
              skipTxValidation: opts.skipTxValidation ?? true,
              skipFeeEnforcement: opts.skipFeeEnforcement ?? true,
              sendMessagesAs: opts.sendMessagesAs,
            })
          : this.simulateViaStubEntrypoint(remainingPayload, {
              from: opts.from,
              feeOptions,
              additionalScopes: opts.additionalScopes,
              skipTxValidation: opts.skipTxValidation ?? true,
              skipFeeEnforcement: opts.skipFeeEnforcement ?? true,
              sendMessagesAs: opts.sendMessagesAs,
            })
        : Promise.resolve(null),
    ])

    return buildMergedSimulationResult(optimizedResults, normalResult)
  }

  protected async simulateViaStubEntrypoint(
    executionPayload: ExecutionPayload,
    opts: {
      from: AztecAddress
      feeOptions: FeeOptions
      additionalScopes?: AztecAddress[]
      skipTxValidation: boolean
      skipFeeEnforcement: boolean
      sendMessagesAs?: AztecAddress
    },
  ): Promise<TxSimulationResultWithAppOffset> {
    const {
      from,
      feeOptions,
      additionalScopes,
      skipTxValidation,
      skipFeeEnforcement,
      sendMessagesAs,
    } = opts

    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload

    const scopes = this.scopesFrom(from, additionalScopes ?? [], sendMessagesAs)
    const overrides = await this.buildAccountOverrides(scopes)

    const stubAccount = await this.createStubAccount(from)
    const executionOptions: DefaultAccountEntrypointOptions = {
      txNonce: Fr.random(),
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }
    const txRequest = await stubAccount.createTxExecutionRequest(
      finalExecutionPayload,
      feeOptions.gasSettings,
      await this.getChainInfo(),
      executionOptions,
    )

    const result = await this.pxe.simulateTx(txRequest, {
      simulatePublic: true,
      skipTxValidation,
      skipFeeEnforcement,
      overrides,
      scopes,
      senderForTags: this.senderForTagsFrom(from, sendMessagesAs),
    })

    const appCallOffset = (feeExecutionPayload?.calls.length ?? 0) + 1
    return TxSimulationResultWithAppOffset.fromResultAndOffset(result, appCallOffset)
  }


  private readonly gate = new AnchorGate()
  private firstAnchor?: Promise<void>

  advance(): Promise<void> {
    const synced = this.gate.advance(() => this.pxe.sync())
    if (!this.firstAnchor) {
      this.firstAnchor = synced
      synced.then(undefined, () => {
        if (this.firstAnchor === synced) this.firstAnchor = undefined
      })
    }
    return synced
  }

  async atAnchor<T>(
    read: () => Promise<T>,
    opts: { fresh?: boolean } = {},
  ): Promise<{ value: T; anchorBlock: number }> {
    if (opts.fresh) await this.advance()
    else await this.anchored()
    return this.gate.lease(async () => {
      const header = await this.pxe.getSyncedBlockHeader()
      return { value: await read(), anchorBlock: Number(header.globalVariables.blockNumber) }
    })
  }

  getNotes(filter: NotesFilter): Promise<NoteDao[]> {
    return this.gate.exclusive(() => this.pxe.debug.getNotes(filter))
  }

  private anchored(): Promise<void> {
    return this.firstAnchor ?? this.advance()
  }

  override async executeUtility(
    call: FunctionCall,
    opts: ExecuteUtilityOptions,
  ): Promise<UtilityExecutionResult> {
    await this.anchored()
    return super.executeUtility(call, opts)
  }

  override async getPrivateEvents<T>(
    eventDef: EventMetadataDefinition,
    eventFilter: PrivateEventFilter,
  ): Promise<PrivateEvent<T>[]> {
    await this.anchored()
    return super.getPrivateEvents(eventDef, eventFilter)
  }

  override async profileTx(
    executionPayload: ExecutionPayload,
    opts: ProfileOptions,
  ): Promise<TxProfileResult> {
    await this.anchored()
    return super.profileTx(executionPayload, opts)
  }

  override sendTx<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    opts: SendTxOptions<W>,
  ): Promise<SendReturn<W>> {
    return this.prover
      .turn(async (progress) => {
        await this.lastSendIncluded(progress)
        return this.sendAtFreshAnchor(executionPayload, opts, progress)
      })
      .catch((err: unknown) => this.refusalOr(executionPayload, err))
  }

  private async refusalOr(payload: ExecutionPayload, err: unknown): Promise<never> {
    const contracts = this.contractServiceFactory && this.contractService
    throw (await sponsorshipRefusal(payload, err, contracts)) ?? err
  }

  private submitted: { txHash: TxHash; expiresAtMs: number } | undefined

  private async lastSendIncluded(progress: SendProgress): Promise<void> {
    const last = this.submitted
    const waitMs = last ? Math.min(last.expiresAtMs - Date.now(), LAST_SEND_WAIT_CAP_MS) : 0
    if (last && waitMs > 0) {
      const deadline = Date.now() + waitMs
      progress.lastSendWait(true)
      await waitForTx(
        { getTxReceipt: (txHash) => this.receiptBy(txHash, deadline) },
        last.txHash,
        { waitForStatus: TxStatus.PROPOSED, timeout: waitMs / 1000 },
        this.pace,
      ).catch(() => undefined)
      progress.lastSendWait(false)
    }
    this.submitted = undefined
  }

  private async receiptBy(txHash: TxHash, deadline: number): Promise<TxReceipt> {
    for (;;) {
      try {
        return await this.aztecNode.getTxReceipt(txHash)
      } catch (err) {
        const left = deadline - Date.now()
        if (left <= 0) throw err
        this.log.warn(`Receipt read of ${txHash} failed; reading again`, err)
        await this.pace.wait(Math.min(RECEIPT_RETRY_MS, left))
      }
    }
  }

  private async sendAtFreshAnchor<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    opts: SendTxOptions<W>,
    progress: SendProgress,
  ): Promise<SendReturn<W>> {
    const timingBench = readTimingBenchFlag()
    const t_entrySync = timingBench ? benchNow() : 0


    const proveTxPerfLogs = readPerfLogFlag()
    let simulationMs = 0
    let simFunctions: ReturnType<typeof extractSimFunctions>

    const flowKind: OriginalFlowKind = opts.kind ?? "send"
    const opId: string = opts.operationId ?? _nextOperationId(flowKind)

    const { value: sent } = await this.atAnchor(async () => {
      const entrySyncMs = timingBench ? benchNow() - t_entrySync : 0
      const t_total_start = Date.now()
      if (timingBench) {
        let simAnchorBlock = "?"
        try {
          const h = await this.pxe.getSyncedBlockHeader()
          simAnchorBlock = h.globalVariables.blockNumber.toString()
        } catch {
        }
        this.log.info(
          `[LazySim] sendTx entry op=${opId} confirmGate=${
            opts.confirmGate !== undefined
          } simAnchorBlock=${simAnchorBlock}`,
        )
      }

      let feeOptions = await this.completeFeeOptions({
        from: opts.from,
        feePayer: executionPayload.feePayer,
        gasSettings: opts.fee?.gasSettings,
      })

      const t_simulation = timingBench || proveTxPerfLogs ? benchNow() : 0
      const simResult = await this.simulateTxAtAnchor(
        executionPayload,
        {
          from: opts.from,
          additionalScopes: opts.additionalScopes,
          sendMessagesAs: opts.sendMessagesAs,
          skipTxValidation: true,
          skipFeeEnforcement: true,
          fee: opts.fee,
        },
        true,
      )
      if (timingBench || proveTxPerfLogs) simulationMs = benchNow() - t_simulation
      if (timingBench) {
        try {
          simFunctions = extractSimFunctions(simResult.stats?.timings)
        } catch {
          simFunctions = undefined
        }
      }

      const offchainEffects = collectOffchainEffects(simResult.privateExecutionResult)
      const capturedWitnesses = await Promise.all(
        offchainEffects.map(async (effect) => {
          try {
            const req = await CallAuthorizationRequest.fromFields(effect.data)
            return await this.createAuthWit(req.onBehalfOf, {
              consumer: effect.contractAddress,
              innerHash: req.innerHash,
            })
          } catch {
            return undefined
          }
        }),
      )
      let effectivePayload = executionPayload
      let declaredDeltaGas = Gas.empty()
      let finalizationRequests: Hex[] | undefined
      let verifyProven: FinalizedPayload["verifyProven"]
      if (opts.finalize) {
        const finalized = await opts.finalize(simResult)
        const simFeePayer = executionPayload.feePayer
        const finalFeePayer = finalized.payload.feePayer
        const feePayerMatches =
          simFeePayer === undefined || finalFeePayer === undefined
            ? simFeePayer === finalFeePayer
            : simFeePayer.equals(finalFeePayer)
        if (!feePayerMatches) {
          throw new Error(
            `sendTx finalize: finalized payload feePayer (${
              finalFeePayer?.toString() ?? "none"
            }) ` + `differs from the simulated payload's (${simFeePayer?.toString() ?? "none"})`,
          )
        }
        effectivePayload = finalized.payload
        finalizationRequests = finalized.finalizationRequests
        verifyProven = finalized.verifyProven
        if (finalized.gasDelta) {
          const { daGas, l2Gas } = finalized.gasDelta
          if (
            !Number.isSafeInteger(daGas) ||
            !Number.isSafeInteger(l2Gas) ||
            daGas < 0 ||
            l2Gas < 0
          ) {
            throw new Error(
              `sendTx finalize: invalid gasDelta (da=${daGas}, l2=${l2Gas}) — must be non-negative integers`,
            )
          }
          declaredDeltaGas = finalized.gasDelta
        }
      }

      for (const aw of capturedWitnesses) {
        if (
          aw &&
          !effectivePayload.authWitnesses.some((existing) =>
            existing.requestHash.equals(aw.requestHash),
          )
        ) {
          effectivePayload.authWitnesses.push(aw)
        }
      }

      const { txsLimits } = await this.node.getNodeInfo()
      const estimated = getGasLimits(simResult.gasUsed, Gas.from(txsLimits.gas), 0)
      const accurateGasSettings = GasSettings.from({
        ...feeOptions.gasSettings,
        gasLimits: opts.fee?.gasSettings?.gasLimits ?? estimated.gasLimits.add(declaredDeltaGas),
        teardownGasLimits: opts.fee?.gasSettings?.teardownGasLimits ?? estimated.teardownGasLimits,
      })
      feeOptions = { ...feeOptions, gasSettings: accurateGasSettings }

      if (opts.confirmGate) {
        const t_gate = timingBench ? benchNow() : 0
        if (timingBench) {
          this.log.info(
            `[LazySim] gate reached op=${opId} preConfirmMs=${Math.round(
              entrySyncMs + simulationMs,
            )} (sync+sim; awaiting user confirm before sign/prove/submit)`,
          )
        }
        try {
          await opts.confirmGate
        } catch (gateErr) {
          if (timingBench) {
            this.log.info(
              `[LazySim] gate rejected op=${opId} gateWaitMs=${Math.round(
                benchNow() - t_gate,
              )} reason=${(gateErr as Error)?.name ?? "unknown"}`,
            )
          }
          throw gateErr
        }
        if (timingBench) {
          this.log.info(
            `[LazySim] gate resolved op=${opId} gateWaitMs=${Math.round(
              benchNow() - t_gate,
            )} — proceeding to sign/prove/submit`,
          )
        }
      }

      const t_pre_prove_start = Date.now()
      const txNonce = Fr.random()
      const txRequest = await this.buildSendRequest(
        effectivePayload,
        opts.from,
        feeOptions,
        txNonce,
      )
      const pre_prove_ms = Date.now() - t_pre_prove_start

      const scopeResult = await (async () => {
        const provenTx = await proveTxWithProgress(
          this.pxe,
          txRequest,
          {
            scopes: this.scopesFrom(opts.from, opts.additionalScopes ?? [], opts.sendMessagesAs),
            senderForTags: this.senderForTagsFrom(opts.from, opts.sendMessagesAs),
          },
          { perfLog: proveTxPerfLogs, logger: this.log, progress, operationId: opId },
        )
        const proveTimings = proveTxPerfLogs ? provenTx.stats?.timings : undefined
        let benchProveScalars: ReturnType<typeof extractProveTimings> = null
        if (timingBench) {
          try {
            benchProveScalars = extractProveTimings(provenTx.stats?.timings)
          } catch {
            benchProveScalars = null
          }
        }

        await verifyProven?.(provenTx)
        assertProvenGasWithinLimits(
          provenTx.publicInputs.gasUsed,
          feeOptions.gasSettings.gasLimits,
          opts.finalize
            ? "Staged send: the finalizer's gasDelta likely under-declares what the finalized payload consumes."
            : "The simulation-derived estimate diverged from proving (PXE state may have changed between the two).",
        )

        if (timingBench) {
          let chainTip = "?"
          try {
            chainTip = (await this.aztecNode.getBlockNumber()).toString()
          } catch {
          }
          this.log.info(
            `[LazySim] proven anchor op=${opId} provenAnchorBlock=${provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.blockNumber.toString()} chainTip=${chainTip}`,
          )

          try {
            const nullifiers = provenTx.publicInputs
              .getNonEmptyNullifiers()
              .map((n) => n.toString())
            this.log.info(
              `[LazySim] proven nullifiers op=${opId} count=${nullifiers.length} [${nullifiers.join(
                ", ",
              )}]`,
            )
          } catch {
          }
        }

        const offchainOutput = extractOffchainOutput(
          provenTx.getOffchainEffects(),
          provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp,
        )
        const tx = await provenTx.toTx()
        const txHash = tx.getTxHash()
        if (await this.aztecNode.getTxEffect(txHash)) {
          throw new Error(`A settled tx with equal hash ${txHash.toString()} exists.`)
        }
        const expiresAtMs = txExpiresAtMs(provenTx.publicInputs.expirationTimestamp)
        await opts.onTxHash?.(txHash.toString(), { expiresAtMs, finalizationRequests })

        progress.stage(ProvingStage.Mining, opId, txHash.toString())
        this.log.debug(`Sending transaction ${txHash}`)

        await this.aztecNode.sendTx(tx).catch((err) => {
          throw nodeRefusal(err, txHash.toString()) ?? this.contextualizeError(err, inspect(tx))
        })
        this.submitted = { txHash, expiresAtMs }
        this.log.info(`Sent transaction ${txHash}`)

        if (timingBench && opts.finalize && opts.operationId) {
          benchmarkRegistry.contributeProve(opId, {
            flow: flowKind,
            sync: entrySyncMs + (benchProveScalars?.sync ?? 0),
            simulation: simulationMs,
            userWitgen: benchProveScalars?.userWitgen ?? 0,
            kernelWitgen: benchProveScalars?.kernelWitgen ?? 0,
            proving: benchProveScalars?.proving ?? 0,
            unaccounted: benchProveScalars?.unaccounted ?? 0,
            incomplete: benchProveScalars === null,
            simFunctions,
          })
        }

        if (opts.from !== NO_FROM) {
          try {
            await this.persistPendingRecord(
              txHash.toString(),
              provenTx.publicInputs.expirationTimestamp,
            )
          } catch (persistErr) {
            throw new SubmittedPendingRecordPersistError(
              txHash.toString(),
              persistErr instanceof Error ? persistErr : new Error(String(persistErr)),
            )
          }
        }

        return { txHash, offchainOutput, proveTimings }
      })()

      const { txHash, offchainOutput, proveTimings } = scopeResult

      if (proveTxPerfLogs) {
        try {
          this.log.info(
            formatProveTxPerfLine({
              preProveMs: pre_prove_ms,
              simulationMs,
              proveTimings,
              totalMs: Date.now() - t_total_start,
            }),
          )
        } catch {
        }
      }

      return { txHash, offchainOutput }
    }, FRESH)
    const { txHash, offchainOutput } = sent

    if (opts.wait === NO_WAIT) {
      return { txHash, ...offchainOutput } as SendReturn<W>
    }

    const waitOpts = typeof opts.wait === "object" ? opts.wait : undefined
    const receipt = await waitForTx(
      this.aztecNode,
      txHash,
      { ...this.defaultWaitOpts, ...waitOpts },
      this.pace,
    )
    this.submitted = undefined
    await bestEffort("unknown", this.advance())

    if (receipt.isMined() && receipt.debugLogs?.length) {
      await displayDebugLogs(receipt.debugLogs, this.getContractName.bind(this))
    }

    return { receipt, ...offchainOutput } as SendReturn<W>
  }


  private async buildSendRequest(
    executionPayload: ExecutionPayload,
    from: AztecAddress | typeof NO_FROM,
    feeOptions: FeeOptions,
    txNonce: Fr,
  ): Promise<TxExecutionRequest> {
    if (from === NO_FROM) {
      const txRequest = await super.createTxExecutionRequestFromPayloadAndFee(
        executionPayload,
        NO_FROM,
        feeOptions,
      )
      return txRequest
    }

    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload
    const chainInfo = await this.getChainInfo()

    const fromAccount = await this.getAccountFromAddress(from)
    const executionOptions: DefaultAccountEntrypointOptions = {
      txNonce,
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }
    return await fromAccount.createTxExecutionRequest(
      finalExecutionPayload,
      feeOptions.gasSettings,
      chainInfo,
      executionOptions,
    )
  }

  private async persistPendingRecord(
    txHash: string,
    kernelExpirationTimestamp?: bigint,
  ): Promise<void> {
    const submittedAt = Date.now()
    const record: PendingTxRecord = {
      txHash,
      expiresAtMs: txExpiresAtMs(kernelExpirationTimestamp, submittedAt),
      submittedAt,
    }
    await this.pendingTxStore.create(record)
  }


  private stubClassIds: Map<AlphaAccountType, Fr> = new Map()

  private stubArtifacts: Map<AlphaAccountType, ContractArtifact> = new Map()

  private stubClassesInitPromise: Promise<void> | undefined

  protected async initStubClasses(): Promise<void> {
    if (this.stubClassIds.size > 0) return
    if (this.stubClassesInitPromise) return this.stubClassesInitPromise

    const registerStub = async (artifact: ContractArtifact) => {
      const { id } = await getContractClassFromArtifact(artifact)
      if (!(await this.pxe.getContractArtifact(id))) await this.pxe.registerContractClass(artifact)
      return id
    }

    this.stubClassesInitPromise = (async () => {
      const alphaArtifact = await getSimulatedAlphaAccountArtifact()
      const alphaId = await registerStub(alphaArtifact)
      this.stubArtifacts.set("alpha", alphaArtifact)
      this.stubClassIds.set("alpha", alphaId)

      const schnorrArtifact = await getStubSchnorrAccountContractArtifact()
      const schnorrId = await registerStub(schnorrArtifact)
      this.stubArtifacts.set("schnorr", schnorrArtifact)
      this.stubClassIds.set("schnorr", schnorrId)

      const ecdsaArtifact = await getStubEcdsaAccountContractArtifact()
      const ecdsaId = await registerStub(ecdsaArtifact)
      this.stubArtifacts.set("ecdsasecp256k1", ecdsaArtifact)
      this.stubArtifacts.set("ecdsasecp256r1", ecdsaArtifact)
      this.stubClassIds.set("ecdsasecp256k1", ecdsaId)
      this.stubClassIds.set("ecdsasecp256r1", ecdsaId)
    })()

    try {
      await this.stubClassesInitPromise
    } catch (err) {
      this.stubClassesInitPromise = undefined
      throw err
    }
  }

  protected async buildAccountOverrides(addresses: AztecAddress[]): Promise<SimulationOverrides> {
    if (addresses.length === 0) {
      return new SimulationOverrides({})
    }

    await this.initStubClasses()
    const contracts: ContractOverrides = {}

    for (const address of addresses) {
      const type = this.accountTypes.get(address.toString())
      if (!type) continue
      const instance = await this.pxe.getContractInstance(address)
      if (!instance) continue
      const stubClassId = this.stubClassIds.get(type)
      const stubArtifact = this.stubArtifacts.get(type)
      if (!stubClassId || !stubArtifact) continue
      contracts[address.toString()] = {
        instance: {
          ...instance,
          currentContractClassId: stubClassId,
        },
      }
    }

    return new SimulationOverrides({ contracts })
  }

  protected async createStubAccount(from: AztecAddress): Promise<BaseAccount> {
    const realAccount = await this.getAccountFromAddress(from)
    const completeAddress = realAccount.getCompleteAddress()
    const type = this.accountTypes.get(from.toString()) ?? "alpha"

    if (type === "alpha") {
      const stubAuth = new StubAlphaAuthProvider()
      const entrypoint = new ObsidionAccountEntrypoint(from, stubAuth)
      return new BaseAccount(entrypoint, stubAuth, completeAddress)
    }
    if (type === "schnorr") {
      return createStubSchnorrAccount(completeAddress)
    }
    return createStubEcdsaAccount(completeAddress)
  }
}
