import {
  BaseWallet,
  buildMergedSimulationResult,
  extractOptimizablePublicStaticCalls,
  simulateViaNode,
  type FeeOptions,
} from "@aztec/wallet-sdk/base-wallet"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FPCPaymentType,
  getFPCContractName,
  getSimulatedAlphaAccountArtifact,
  ContractName,
} from "@obsidion/contracts"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { SimulationOverrides, type ContractOverrides } from "@aztec/stdlib/tx"
import { StubAlphaAuthProvider } from "./alpha/auth/StubAlphaAuthProvider.js"
import { ObsidionAccountEntrypoint } from "./alpha/account/ObsidionAccountEntrypoint.js"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  createStubSchnorrAccount,
  getStubSchnorrAccountContractArtifact,
} from "@aztec/accounts/schnorr/stub/lazy"
import {
  createStubEcdsaAccount,
  getStubEcdsaAccountContractArtifact,
} from "@aztec/accounts/ecdsa/stub/lazy"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
import {
  ObsidionAccountContractManager,
  AlphaContractManagerOptions,
} from "./alpha/account/ObsidionAccountContractManager.js"
import { alphaKeyId } from "./alpha/account/alphaKeyId.js"
import { AlphaAuthProvider } from "./alpha/auth/AlphaAuthProvider.js"
import {
  collectOffchainEffects,
  ExecutionPayload,
  mergeExecutionPayloads,
  type TxExecutionRequest,
  type TxProfileResult,
  type TxProvingResult,
  type UtilityExecutionResult,
} from "@aztec/stdlib/tx"
import { CallAuthorizationRequest } from "@aztec/aztec.js/authorization"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import {
  Aliased,
  ContractInitializationStatus,
  TxSimulationResultWithAppOffset,
  type ExecuteUtilityOptions,
  type PrivateEvent,
  type PrivateEventFilter,
  type ProfileOptions,
} from "@aztec/aztec.js/wallet"
import { Account, NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  Contract,
  SendInteractionOptions,
  SimulateInteractionOptions,
} from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { ContractArtifact, FunctionCall, type EventMetadataDefinition } from "@aztec/stdlib/abi"
import { FEE_MULTIPLIER, getBlockBaseMaxFees } from "../utils/index.js"
import { DEFAULT_WAIT_OPTS } from "../utils/constants.js"
import {
  AccountFeePaymentMethodOptions,
  type DefaultAccountEntrypointOptions,
} from "@aztec/entrypoints/account"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { assertProvenGasWithinLimits, type PayloadFinalizer } from "./stagedExecution.js"
import { ObsidionFeeJuicePaymentMethod } from "../feePaymentMethod/index.js"
import { ClientFeeService } from "../services/ClientFeeService.js"
import { FeeUnavailableError } from "./FeeUnavailableError.js"
import {
  ProvingStage,
  provingProgress,
  type OriginalFlowKind,
  type ProvingOperationContext,
  type ReplacementLegKind,
  type TxKind,
} from "@obsidion/proving-progress"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { computeSiloedPrivateInitializationNullifier } from "@aztec/stdlib/hash"
import { jsonStringify } from "@aztec/foundation/json-rpc"
import {
  PerfBucketAccumulator,
  proveTxWithProgress,
  readPerfLogFlag,
  readTimingBenchFlag,
  throwIfCancelled,
} from "./proving-progress-helpers.js"
import { benchmarkRegistry } from "./benchmark/benchmarkRegistry.js"
import { benchNow, extractProveTimings } from "./benchmark/proveTimingExtract.js"
import { extractSimFunctions } from "./benchmark/simFunctionExtract.js"
import {
  type InteractionWaitOptions,
  NO_WAIT,
  type SendReturn,
  type WaitOpts,
  extractOffchainOutput,
} from "@aztec/aztec.js/contracts"
import { getGasLimits } from "@aztec/wallet-sdk/base-wallet"
import type { SendOptions } from "@aztec/aztec.js/wallet"
import { waitForTx } from "@aztec/aztec.js/node"
import { displayDebugLogs } from "@aztec/pxe/client/lazy"
import { inspect } from "util"
import {
  InMemoryPendingTxStore,
  type IPendingTxStore,
  type PendingTxRecord,
} from "./pending/index.js"
import { buildCancelTxRequest, type MasterKeyProvider } from "./cancel/buildCancelTxRequest.js"
import { ProvenTx } from "./ProvenTx.js"

export type CreateObsidionAccountWalletOptions = {
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

/** Whether an alpha account is set up, and which of a set of P-256 keys it has enabled. */
export type AlphaKeyStatus = {
  initialized: boolean
  /** Enabled candidates, in hex as given. Empty when not initialized. */
  enabled: string[]
}

export interface FeePaymentOptions {
  gasSettings?: GasSettings
}

export interface ObsidionWalletOptions {
  /** Defaults to in-memory. Mobile injects the encrypted front-core `PendingTxStore`. */
  pendingTxStore?: IPendingTxStore
  /** Only `proveCancel` needs it (ovsk/tsk for `entrypoint_cancel`'s auth check). */
  masterKeyProvider?: MasterKeyProvider
}

/**
 * User-facing inputs hashed into a parked prove's `inputFingerprint`, so a retap can be matched
 * without re-deriving fee options or the payload. The `kind` discriminator leads the hash, so
 * different flows never match. In-memory only, so no version skew.
 */
export type ParkedProveInputs = ParkedSendInputs | ParkedWithdrawInputs | ParkedPaylinkCreateInputs

export interface ParkedSendInputs {
  kind: "send"
  recipient: AztecAddress
  amount: bigint
  assetAddress: AztecAddress
  note?: string
  feeMethodKind: "zkapp-attest" | "sponsored" | "native"
}

export interface ParkedWithdrawInputs {
  kind: "withdraw"
  /** L1 destination, 0x-prefixed lowercased hex. */
  recipient: string
  amount: bigint
  tokenSymbol: string
  recipientAlias?: string
  feeMethodKind: "zkapp-attest" | "sponsored" | "native"
}

/** No asset field: paylinks are single-asset, and adding one later must also extend the fingerprint. */
export interface ParkedPaylinkCreateInputs {
  kind: "paylink-create"
  flavor: "direct" | "email"
  amount: bigint
  expirationDays: number
  /** Recipient email when `flavor === "email"`. */
  validationValue?: string
  feeMethodKind: "zkapp-attest" | "sponsored" | "native"
}

/** `'mismatch'` is computed by the caller via `matchesParkedProve`; the wallet never sees UI state. */
export type ParkedProveStatusValue = "none" | "pending" | "ready" | "failed"

export type SuspendCurrentProvePhase = "parked" | "too-late" | "no-active-prove"

export type RequestLocalCancelPhase =
  | "aborted-local"
  | "too-late"
  | "no-active-prove"
  | "suspended-no-op"

/**
 * `aztecNode.sendTx` succeeded but the pending record did not persist. Carries `txHash` so the
 * caller can show "submitted, tracking failed" rather than a generic send failure.
 */
export class SubmittedPendingRecordPersistError extends Error {
  override readonly name = "SubmittedPendingRecordPersistError"
  constructor(public readonly txHash: string, public override readonly cause: Error) {
    super(`Tx ${txHash} submitted but pending-record persist failed: ${cause.message}`)
  }
}

/** The one parked prove. Written by `suspendCurrentProve`, read by `sendTx`'s fast path. */
interface ParkedProveSlot {
  /** sha256 over canonical(executionPayload ‖ feeOptions ‖ txNonce). */
  key: string
  /** sha256 over (kind ‖ flow inputs ‖ feeMethodKind). */
  inputFingerprint: string
  /** Flow kind written onto the pending record when the parked prove is resumed. */
  kind: OriginalFlowKind
  promise: Promise<TxProvingResult>
  payload: ExecutionPayload
  feeOptions: FeeOptions
  txNonce: Fr
  /** Identity guard against the registered ProvingOperationContext. */
  operationId: string
  /** Read by the AppState 'active' watchdog. */
  suspendedAt: number
  status: ParkedProveStatusValue
  provenTx?: TxProvingResult
  error?: unknown
}

/** Returned by the `withProvingScope` body when the prove was suspended rather than completed. */
class ParkSentinel {
  constructor(public readonly parkedProveKey: string) {}
}

/**
 * Canonical key for NO_FROM sends. They never park (no user fee leg to bump), and this is not a
 * sha256 digest, so the parked fast path always falls through for them.
 */
const NO_FROM_UNPARKED_KEY = "obsidion.cancel.canonicalKey.no-from.unparked"

/** Extra `sendTx` return branch, only observable by callers that invoke `suspendCurrentProve`. */
export interface ParkedSendReturn {
  status: "parked"
  parkedProveKey: string
}

let _operationCounter = 0
const _nextOperationId = (kind: TxKind) => `${kind}_${++_operationCounter}_${Date.now()}`

/**
 * Lets the UI mint the op id at Confirm and pass it through `sendTx` opts, so its row and the
 * wallet's `provingProgress` events share one id.
 */
export function nextOperationId(kind: TxKind): string {
  return _nextOperationId(kind)
}

/**
 * Picks the stub class for kernelless simulation. Both ECDSA curves share one stub: its `is_valid`
 * returns true unconditionally.
 */
export type AlphaAccountType = "alpha" | "schnorr" | "ecdsasecp256k1" | "ecdsasecp256r1"

/** Wallet for the alpha (non-modular) account system. Auth is handled by AlphaAuthProvider. */
export class ObsidionWallet extends BaseWallet {
  public accounts: Map<string, Account> = new Map()
  /**
   * Merged under caller opts on every tx wait. The product wallet resolves at PROPOSED; test and
   * backend wallets override to `{}` (CHECKPOINTED) because sdk integration tests share anvil
   * account #0 with the sandbox sequencer's L1 publisher.
   */
  public readonly defaultWaitOpts: WaitOpts = DEFAULT_WAIT_OPTS
  /** address -> account type, for stub selection. Missing addresses default to `'alpha'`. */
  public accountTypes: Map<string, AlphaAccountType> = new Map()
  public feeService: ClientFeeService | null = null

  /** `ObsidionAccountEntrypoint` still forces `cancellable=false` on the `isSetup` branch. */
  protected override cancellableTransactions = true

  /** Public so tests can introspect; the store API is the only mutation path. */
  public readonly pendingTxStore: IPendingTxStore

  public readonly masterKeyProvider: MasterKeyProvider | undefined

  /** At most one. A second `suspendCurrentProve` throws `ParkedProveExists`. */
  private parkedProve: ParkedProveSlot | undefined

  constructor(public pxe: PXE, public node: AztecNode, opts?: ObsidionWalletOptions) {
    super(pxe, node)
    this.pendingTxStore = opts?.pendingTxStore ?? new InMemoryPendingTxStore()
    this.masterKeyProvider = opts?.masterKeyProvider
  }

  setFeeService(service: ClientFeeService | null): void {
    this.feeService = service
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
    walletOpts?: ObsidionWalletOptions,
  ): Promise<ObsidionWallet> {
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      ...overridePXEConfig,
      // The wallet owns sync cadence (see the manual-sync section). Forced LAST: an override that
      // seeds from `getPXEConfig()` carries `autoSync: true` and would otherwise win.
      autoSync: false,
    })
    const l1Contracts = await node.getL1ContractAddresses()
    const rollupAddress = l1Contracts.rollupAddress
    // Rollup-keyed default so restarts reuse the cache; tests pass their own for isolation.
    pxeConfig.dataDirectory = pxeConfig.dataDirectory ?? `pxe-${rollupAddress}`

    const pxe = await createPXELazy(node, pxeConfig, options)
    return new ObsidionWallet(pxe, node, walletOpts)
  }

  /**
   * Wrap an existing PXE. Only the DI unit tests use this, with stubs. A real PXE injected here
   * should have `autoSync: false`; stubs need a no-op `sync()`.
   */
  static async createWithPXE(
    pxe: PXE,
    node: AztecNode,
    walletOpts?: ObsidionWalletOptions,
  ): Promise<ObsidionWallet> {
    return new ObsidionWallet(pxe, node, walletOpts)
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
    return ContractService.getInstance().getArtifactForContract(this.getAccountContractName())
  }

  protected getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountAlpha
  }

  protected async getContractManagerOptions(): Promise<AlphaContractManagerOptions> {
    return {
      artifact: await this.getAccountArtifact(),
      contractName: this.getAccountContractName(),
    }
  }

  protected createInitializationChecker() {
    return async (address: AztecAddress) => {
      const metadata = await this.getContractMetadata(address)
      return metadata.initializationStatus === ContractInitializationStatus.INITIALIZED
    }
  }

  async createObsidionAccount(
    secretKey: Fr,
    authProvider: AlphaAuthProvider,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    const { updateStatus } = options ?? {}
    updateStatus?.(`Crafting account...`)

    const accountContractManager = await ObsidionAccountContractManager.create(
      secretKey,
      await this.getContractManagerOptions(),
      true,
    )

    const obsidionAccount = new ObsidionAccount(
      await accountContractManager.getCompleteAddress(),
      accountContractManager,
      authProvider,
      await this.node.getNodeInfo(),
      this.createInitializationChecker(),
    )

    this.addAccount(accountContractManager.address, obsidionAccount)
    return obsidionAccount
  }

  /**
   * Address from a candidate MSK with no side effects (no PXE registration, no `addAccount`), so
   * recovery can check a candidate against the stored address before committing it. The address
   * does not depend on the auth provider.
   */
  public async deriveAccountAddress(secretKey: Fr): Promise<AztecAddress> {
    const accountContractManager = await ObsidionAccountContractManager.create(
      secretKey,
      await this.getContractManagerOptions(),
      false,
    )
    const completeAddress = await accountContractManager.getCompleteAddress()
    return completeAddress.address
  }

  /**
   * Which of `pubkeyHexes` the account has enabled, with no transaction. Keys can only be enabled
   * by setup, so an uninitialized account (setup nullifier absent) is answered without registering
   * it in the PXE. The account is never added to this wallet.
   */
  public async readAlphaKeyStatus(
    secretKey: Fr,
    pubkeyHexes: readonly string[],
  ): Promise<AlphaKeyStatus> {
    const manager = await ObsidionAccountContractManager.create(
      secretKey,
      await this.getContractManagerOptions(),
    )
    const { address, initializationHash } = await manager.getContractInstance()
    const setupNullifier = await computeSiloedPrivateInitializationNullifier(
      address,
      initializationHash,
    )
    if (!(await this.aztecNode.getNullifierMembershipWitness("latest", setupNullifier))) {
      return { initialized: false, enabled: [] }
    }
    await manager.registerAccount()
    const methods = Contract.at(address, manager.getContractArtifact(), this).methods
    const enabled: string[] = []
    for (const pubkeyHex of pubkeyHexes) {
      const sim = await methods.get_key_status!(await alphaKeyId(pubkeyHex)).simulate({
        from: address,
      })
      if (sim.result === true) enabled.push(pubkeyHex)
    }
    return { initialized: true, enabled }
  }

  private getObsidionAccountPromise: Promise<ObsidionAccount> | null = null

  public async getObsidionAccountWallet(
    secretKey: Fr,
    authProvider: AlphaAuthProvider,
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccount> {
    if (this.getObsidionAccountPromise) {
      return await this.getObsidionAccountPromise
    }

    this.getObsidionAccountPromise = (async () => {
      try {
        let accountContractManager: ObsidionAccountContractManager
        let compAddress: CompleteAddress
        const cmOptions = await this.getContractManagerOptions()

        if (options.completeAddress) {
          accountContractManager = await ObsidionAccountContractManager.createFromCompleteAddress(
            secretKey,
            options.completeAddress,
            cmOptions,
            options.register ?? false,
          )
          compAddress = options.completeAddress
        } else {
          accountContractManager = await ObsidionAccountContractManager.create(
            secretKey,
            cmOptions,
            options.register ?? false,
          )
          compAddress = await accountContractManager.getCompleteAddress()
        }

        const obsidionAccount = new ObsidionAccount(
          compAddress,
          accountContractManager,
          authProvider,
          await this.node.getNodeInfo(),
          this.createInitializationChecker(),
        )

        this.addAccount(accountContractManager.address, obsidionAccount)

        await new Promise((resolve) => setTimeout(resolve, 500))

        return obsidionAccount
      } catch (error) {
        this.getObsidionAccountPromise = null
        throw error
      }
    })()

    return await this.getObsidionAccountPromise
  }

  async getDefaultSendOptions(
    from: AztecAddress,
    options?: FeePaymentOptions,
  ): Promise<SendInteractionOptions> {
    // Fail closed: no fallback to a sponsor FPC fee juice method (drainable on mainnet).
    if (!this.feeService) {
      throw new FeeUnavailableError("feeService-not-configured")
    }

    const contractService = ContractService.getInstance()
    const gas = options?.gasSettings || (await this.getGasSettings())

    const fpcAddress = await contractService.getContractAddress(
      getFPCContractName(FPCPaymentType.OBSIDION_FPC),
    )
    if (!fpcAddress) {
      throw new FeeUnavailableError("feeService-not-configured")
    }

    const paymentMethod = await this.feeService.getFeePaymentMethod(from, fpcAddress, gas)
    return { from, fee: { paymentMethod } }
  }

  // TODO: use this with the simulation results
  protected async getGasSettings(): Promise<GasSettings> {
    // Block base fee, not the min-fee floor, or the tx is dropped as underpriced.
    const maxFeesPerGas = (await getBlockBaseMaxFees(this.node)).mul(FEE_MULTIPLIER)
    // gasLimits = the network's per-tx admission limit.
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

  /**
   * Two legs in parallel, merged back into call order: leading public-static calls go straight to
   * `node.simulatePublicCalls`; the rest run through the stub-account entrypoint with the sender's
   * class overridden, so PXE skips kernels. Authwits pass through unchecked (the stub's
   * `verify_private_authwit` always returns valid).
   */
  override async simulateTx(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
  ): Promise<TxSimulationResultWithAppOffset> {
    // `sendTx` calls `simulateTxAssumingSynced` directly under its own single sync.
    await this.syncPXEUnlessPinned()
    return this.simulateTxAssumingSynced(executionPayload, opts)
  }

  /** `simulateTx` without the entry sync. The caller owns freshness. */
  private async simulateTxAssumingSynced(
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

    // NO_FROM has no sender for the public-static fast path; everything goes through the entrypoint.
    const { optimizableCalls, remainingCalls } =
      opts.from === NO_FROM
        ? { optimizableCalls: [], remainingCalls: executionPayload.calls }
        : extractOptimizablePublicStaticCalls(executionPayload)
    const remainingPayload: ExecutionPayload = {
      ...executionPayload,
      calls: remainingCalls,
    }

    // PXE's synced header, or the node's on cold start.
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
            // Never NO_FROM here: optimizableCalls is empty for it.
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
          ? // No sender account to stub; upstream's DefaultEntrypoint.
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

  /**
   * Stub-account txRequest simulated with the sender's class re-pointed to the simulated stub. Do
   * not pass `skipKernels: false`: PXE rejects contract overrides with kernel execution.
   */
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

    // `isSetup` follows the real account so the alpha stub dispatches to `entrypoint_setup*` for
    // fresh accounts; `entrypoint` asserts initialization and would push a read request for a
    // nullifier not yet on chain. Schnorr/ECDSA entrypoints have no `isSetup`.
    const type = this.accountTypes.get(from.toString()) ?? "alpha"
    const realAccount = (await this.getAccountFromAddress(from)) as unknown as {
      getIsInitialized?: () => Promise<boolean>
    }
    const isInitialized = (await realAccount.getIsInitialized?.()) ?? true
    const isSetup = type === "alpha" && !isInitialized

    const stubAccount = await this.createStubAccount(from)
    const baseExecutionOptions = {
      txNonce: Fr.random(),
      cancellable: this.cancellableTransactions,
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }
    // The stub ignores the pubkey bytes, so zeros match `StubAlphaAuthProvider`.
    const executionOptions =
      type === "alpha"
        ? {
            ...baseExecutionOptions,
            isSetup,
            setupParams: isSetup
              ? { pubkeyX: Buffer.alloc(32), pubkeyY: Buffer.alloc(32) }
              : undefined,
          }
        : baseExecutionOptions
    const txRequest = await stubAccount.createTxExecutionRequest(
      finalExecutionPayload,
      feeOptions.gasSettings,
      await this.getChainInfo(),
      executionOptions as DefaultAccountEntrypointOptions,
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

  // ────────────────────────────────────────────────────────────────────────
  // Manual PXE sync
  //
  // The PXE runs with `autoSync: false`; the wallet syncs on demand:
  //   - `sendTx`: one sync covering pre-simulation, finalize and proving.
  //   - `simulateTx` and the read paths below: one sync on entry, unless a send is in flight.
  //   - proves outside `sendTx` (cancel, speed-up): `proveTxWithProgress`'s `sync` flag.
  // No boot-time sync.
  //
  // ANCHOR PIN: adopting a newer anchor block wipes the PXE's contract-sync cache and forces the
  // next execution to re-run full note discovery (tens of seconds on a populated account). It
  // also re-opens the sim-vs-attestation drift window the single send sync closes. So while a
  // send is in flight, reads skip their sync and execute at the send's anchor — at most one
  // send-duration stale, fine for balances, events and profiling.
  // ────────────────────────────────────────────────────────────────────────

  /** In-flight `sendTx` count. A depth only as re-entrancy hygiene; sends are single-flight. */
  private anchorPinDepth = 0

  private async syncPXEUnlessPinned(): Promise<void> {
    if (this.anchorPinDepth > 0) {
      return
    }
    await this.pxe.sync()
  }

  override async executeUtility(
    call: FunctionCall,
    opts: ExecuteUtilityOptions,
  ): Promise<UtilityExecutionResult> {
    await this.syncPXEUnlessPinned()
    return super.executeUtility(call, opts)
  }

  /** Utility read at the current anchor, no entry sync. For callers that just synced. */
  executeUtilityAssumingSynced(
    call: FunctionCall,
    opts: ExecuteUtilityOptions,
  ): Promise<UtilityExecutionResult> {
    return super.executeUtility(call, opts)
  }

  /**
   * Events plus a projection on one sync. Throws if the anchor moved in between (concurrent wallet
   * ops can advance PXE); callers retry rather than publish mixed state.
   */
  async getPrivateEventsSnapshot<T, P>(
    eventDef: EventMetadataDefinition,
    eventFilter: PrivateEventFilter,
    readProjection: () => Promise<P>,
  ): Promise<{ events: PrivateEvent<T>[]; projection: P; anchorBlock: number }> {
    await this.syncPXEUnlessPinned()
    const before = await this.pxe.getSyncedBlockHeader()
    const beforeHash = (await before.hash()).toString()
    const events = await super.getPrivateEvents<T>(eventDef, eventFilter)
    const projection = await readProjection()
    const after = await this.pxe.getSyncedBlockHeader()
    if ((await after.hash()).toString() !== beforeHash) {
      throw new Error("PXE anchor changed during wallet snapshot; retry the read")
    }
    return { events, projection, anchorBlock: Number(before.globalVariables.blockNumber) }
  }

  override async getPrivateEvents<T>(
    eventDef: EventMetadataDefinition,
    eventFilter: PrivateEventFilter,
  ): Promise<PrivateEvent<T>[]> {
    await this.syncPXEUnlessPinned()
    return super.getPrivateEvents(eventDef, eventFilter)
  }

  override async profileTx(
    executionPayload: ExecutionPayload,
    opts: ProfileOptions,
  ): Promise<TxProfileResult> {
    await this.syncPXEUnlessPinned()
    return super.profileTx(executionPayload, opts)
  }

  /**
   * Drives provingProgress events and the cancel / suspend model around the upstream send.
   *
   * Emits: reset on entry; Simulating right before `pxe.proveTx` (inside `proveTxWithProgress`;
   * Witgen/Proving come from the mobile prover, or not at all on web/backend); Mining after
   * `toTx()` and right before `aztecNode.sendTx`.
   *
   * Branches: parked-prove fast path on key match; discard + normal path on mismatch; normal path
   * inside `withProvingScope`. Persist happens after a successful submit, so a submit error has
   * nothing to clean up.
   */
  override async sendTx<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    opts: SendOptions<W> & {
      operationId?: string
      /** Flow that originated the tx; threaded to op-id minting, scope, pending record, cancel emit. Defaults to `"send"`. */
      kind?: OriginalFlowKind
      /**
       * Staged execution (`stagedExecution.ts`): the given payload is only simulated; the
       * finalizer's payload is what gets keyed, proven and persisted. Gas limits become
       * `estimate(pre-sim) + gasDelta`, checked against the proven tx before submit. Producer:
       * `buildTeeOperation`.
       */
      finalize?: PayloadFinalizer
      /**
       * Lazy-start gate. Sync, pre-simulation, finalize, estimation and zero-witness authwit
       * capture run before it (node + TEE, no passkey, no scope, no submit); everything after
       * blocks on it. Reject with an AbortError to abort before signing.
       */
      confirmGate?: Promise<unknown>
      /** Read right before the passkey sign in the entrypoint, so a late cancel aborts before the OS sheet. */
      isCancelled?: () => boolean
    },
  ): Promise<SendReturn<W>> {
    // Read before the entry sync: the sync is the first timed phase.
    const timingBench = readTimingBenchFlag()

    // Pin before the entry sync so no unpinned await exists in the send. Released exactly once on
    // every exit path. A re-entrant send (it dies with LocalProvingInFlight at the proving scope)
    // skips its own sync and rides the first send's anchor rather than adopting a newer one.
    const anchorAlreadyPinned = this.anchorPinDepth > 0
    this.anchorPinDepth++
    let pinReleased = false
    const releaseAnchorPin = (): void => {
      if (!pinReleased) {
        pinReleased = true
        this.anchorPinDepth--
      }
    }

    // THE sync for the whole send: pre-simulation, finalize (TEE attestation) and proving all
    // execute at this anchor.
    let entrySyncMs = 0
    try {
      const t_entrySync = timingBench ? benchNow() : 0
      if (!anchorAlreadyPinned) {
        await this.pxe.sync()
      }
      entrySyncMs = timingBench ? benchNow() - t_entrySync : 0
    } catch (err) {
      releaseAnchorPin()
      throw err
    }

    // NO_FROM sends (FPC-sponsored batches, signerless deploys) ride the same pipeline: both
    // `simulateTxAssumingSynced` and `buildSendRequest` dispatch to upstream's DefaultEntrypoint.
    // Only pending-record persistence is skipped for them.

    const proveTxPerfLogs = readPerfLogFlag()
    let simulationMs = 0
    let simFunctions: ReturnType<typeof extractSimFunctions>

    const buckets = proveTxPerfLogs ? new PerfBucketAccumulator() : null
    buckets?.subscribe()
    const t_total_start = Date.now()

    // Resolved outside withProvingScope so the AbortError catch has it after the scope cleared
    // its context. A caller-supplied id wins so the UI row and the wallet emit the same id.
    const flowKind: OriginalFlowKind = opts.kind ?? "send"
    const opId: string = opts.operationId ?? _nextOperationId(flowKind)
    // A prelude AbortError (before withProvingScope) has nothing to terminalize.
    let provingScopeEntered = false

    try {
      // Inside the try: a throwing listener must not leak the pin.
      provingProgress.emitReset()

      if (timingBench) {
        // Bench-only anchor-drift probe; compared against the proven anchor below.
        let simAnchorBlock = "?"
        try {
          const h = await this.pxe.getSyncedBlockHeader()
          simAnchorBlock = h.globalVariables.blockNumber.toString()
        } catch {
          /* bench-only; ignore */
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

      // ─── (0) Kernelless pre-simulation ──────────────────────────────────
      // Yields the authwits contract code requested via `emit_offchain_effect` and the exact gas
      // the prove will use (padding 0: gas is deterministic per call). Caller-supplied limits still
      // win. Finalize, authwit append and gas overwrite all happen before the parked-key check so
      // the candidate key matches how the parked key was computed.
      const t_simulation = timingBench ? benchNow() : 0
      const simResult = await this.simulateTxAssumingSynced(
        executionPayload,
        {
          from: opts.from,
          additionalScopes: opts.additionalScopes,
          sendMessagesAs: opts.sendMessagesAs,
          skipTxValidation: true,
          skipFeeEnforcement: true,
          // Caller-declared limits bind estimation too: FPC max-fee checks reject the estimation
          // defaults, which sit an order of magnitude above any real tx.
          fee: opts.fee,
        },
        // Estimation pass: completeFeeOptions loosens gas for the sim.
        true,
      )
      if (timingBench) {
        simulationMs = benchNow() - t_simulation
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
            // Other offchain effects (e.g. paylink ciphertexts) fail `fromFields`; not ours.
            return undefined
          }
        }),
      )
      // ─── (0b) Staged finalize ───────────────────────────────────────────
      // Runs outside `withProvingScope`: a throw here is a plain rejection with no terminal emit.
      let effectivePayload = executionPayload
      let declaredDeltaGas = Gas.empty()
      if (opts.finalize) {
        const finalized = await opts.finalize(simResult)
        // Fee options were derived from the simulated feePayer and are not recomputed.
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
        if (finalized.gasDelta) {
          const { daGas, l2Gas } = finalized.gasDelta
          // Sanity only; the kernel tail and the pre-submit guard enforce correctness.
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

      // Dedupe by requestHash: the same payload is reused across the parked fast path and retries,
      // and a duplicate authwit shifts `intentHashes` out of step with the entrypoint capsule. On
      // the staged path the witnesses came from the preparatory payload but belong to the finalized
      // one; the emitting calls are identical in both.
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

      // Limits = simulation estimate + finalizer-declared delta (the finalized payload's extra
      // consumption was never simulated). Caller-supplied limits win wholesale.
      const { txsLimits } = await this.node.getNodeInfo()
      const estimated = getGasLimits(simResult.gasUsed, Gas.from(txsLimits.gas), 0)
      const accurateGasSettings = GasSettings.from({
        ...feeOptions.gasSettings,
        gasLimits: opts.fee?.gasSettings?.gasLimits ?? estimated.gasLimits.add(declaredDeltaGas),
        teardownGasLimits: opts.fee?.gasSettings?.teardownGasLimits ?? estimated.teardownGasLimits,
      })
      feeOptions = { ...feeOptions, gasSettings: accurateGasSettings }

      // ─── Confirm gate ──────────────────────────────────────────────────
      // Nothing below (parked fast path, passkey sign, prove, submit) runs until it resolves.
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

      // ─── (1) Parked-prove fast path ─────────────────────────────────────
      const parkedFastPath = await this.tryParkedFastPath(effectivePayload, feeOptions, opts)
      if (parkedFastPath !== undefined) {
        return parkedFastPath as SendReturn<W>
      }

      // ─── (3) Normal path ────────────────────────────────────────────────
      const t_pre_prove_start = Date.now()
      const txNonce = Fr.random()
      const { txRequest, canonicalKey } = await this.buildSendRequest(
        effectivePayload,
        opts.from,
        feeOptions,
        txNonce,
        opts.isCancelled,
      )
      const pre_prove_ms = Date.now() - t_pre_prove_start

      const scopeResult = await this.withProvingScope(
        async (ctx) => {
          throwIfCancelled()

          // Not awaited yet: `suspendCurrentProve` grabs the bare promise via the marker below.
          const provePromise = proveTxWithProgress(
            this.pxe,
            txRequest,
            {
              scopes: this.scopesFrom(opts.from, opts.additionalScopes ?? [], opts.sendMessagesAs),
              senderForTags: this.senderForTagsFrom(opts.from, opts.sendMessagesAs),
            },
            { perfLog: proveTxPerfLogs, logger: this.log },
          )
          // Safety net so an orphaned failure after a discard is never `unhandledrejection`.
          provePromise.catch(() => {})

          // `suspendCurrentProve` settles this deferred so the scope returns a ParkSentinel at
          // once instead of waiting for the prove.
          let onSuspend!: (key: string) => void
          const suspendDeferred = new Promise<ParkSentinel>((resolve) => {
            onSuspend = (key: string) => resolve(new ParkSentinel(key))
          })
          this._pendingSuspendMarker = {
            operationId: ctx.operationId,
            promise: provePromise,
            payload: effectivePayload,
            feeOptions,
            txNonce,
            canonicalKey,
            alreadySubmitted: false,
            onSuspend,
          }

          let provenTx: TxProvingResult
          // Read before `toTx()` so a sample never depends on post-prove transforms.
          let benchProveScalars: ReturnType<typeof extractProveTimings> = null
          try {
            const winner = await Promise.race([provePromise, suspendDeferred])

            if (winner instanceof ParkSentinel) {
              return winner
            }

            // Microtask race: a suspend may have parked our op after the race settled. The parked
            // slot then owns the submit.
            const slot = this.parkedProve
            if (slot && slot.operationId === ctx.operationId) {
              return new ParkSentinel(slot.key)
            }

            provenTx = winner
            if (timingBench) {
              try {
                benchProveScalars = extractProveTimings(provenTx.stats?.timings)
              } catch {
                benchProveScalars = null
              }
            }
          } finally {
            // Prove outcome decided; suspend now reads `ctx.submitStarted` instead.
            if (this._pendingSuspendMarker?.operationId === ctx.operationId) {
              this._pendingSuspendMarker = undefined
            }
          }

          // Submit + persist stay inside the scope so `ctx.submitStarted` is visible to
          // `requestLocalCancel`: a tap during submit is 'too-late', not 'no-active-prove'.

          // The sequencer would reject an over-limit tx anyway; failing here is free and the
          // message says whether to suspect the finalizer or estimation drift.
          assertProvenGasWithinLimits(
            provenTx.publicInputs.gasUsed,
            feeOptions.gasSettings.gasLimits,
            opts.finalize
              ? "Staged send: the finalizer's gasDelta likely under-declares what the finalized payload consumes."
              : "The simulation-derived estimate diverged from proving (PXE state may have changed between the two).",
          )

          if (timingBench) {
            // Bench-only probes. Anchor: with autoSync off the proven anchor always equals the sim
            // anchor, so chainTip (a plain RPC read) is the witness that a block crossed the window
            // and the pin held. Nullifiers: index 0 is poseidon2([tx_nonce]) and always differs;
            // matching spent-note nullifiers across runs mean same-note re-selection.
            let chainTip = "?"
            try {
              chainTip = (await this.aztecNode.getBlockNumber()).toString()
            } catch {
              /* bench-only; ignore */
            }
            this.log.info(
              `[LazySim] proven anchor op=${opId} provenAnchorBlock=${provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.blockNumber.toString()} chainTip=${chainTip}`,
            )

            try {
              const nullifiers = provenTx.publicInputs
                .getNonEmptyNullifiers()
                .map((n) => n.toString())
              this.log.info(
                `[LazySim] proven nullifiers op=${opId} count=${
                  nullifiers.length
                } [${nullifiers.join(", ")}]`,
              )
            } catch {
              /* bench-only; ignore */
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

          // Last abort seam; after this `requestLocalCancel` returns 'too-late'.
          throwIfCancelled()

          // Set before `aztecNode.sendTx`: nothing below checks the abort signal, so a cancel must
          // return 'too-late' rather than fire it.
          ctx.submitStarted = true

          // The op id and the client-side txHash let `TxLifecycleService` flip the row to MINING
          // and stamp the real hash before submit, giving the cancel router a clean pre/post-submit
          // boundary without waiting for the caller's post-mining patch.
          provingProgress.emitStageStart(ProvingStage.Mining, opId, txHash.toString())
          this.log.debug(`Sending transaction ${txHash}`)

          await this.aztecNode.sendTx(tx).catch((err) => {
            throw this.contextualizeError(err, inspect(tx))
          })
          this.log.info(`Sent transaction ${txHash}`)

          // Only after a successful submit (a persist-error tx is still on-chain, so before the
          // persist). Gated on staged sends with a caller id, symmetric with the finalizer's
          // `contributeTee`: anything else would mint a never-finalizable orphan.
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

          // NO_FROM skips tracking: cancel/speed-up rebuild through the account entrypoint, and a
          // sponsored batch has no user fee leg to bump.
          if (opts.from !== NO_FROM) {
            try {
              // TODO(paylink self-tag): record drops opts.sendMessagesAs, so a later speed-up
              // re-tags (creator → paylink).
              await this.persistPendingRecord({
                txHash: txHash.toString(),
                txNonce,
                from: opts.from,
                executionPayload: effectivePayload,
                feeOptions,
                kind: flowKind,
                kernelExpirationTimestamp: provenTx.publicInputs.expirationTimestamp,
              })
            } catch (persistErr) {
              throw new SubmittedPendingRecordPersistError(
                txHash.toString(),
                persistErr instanceof Error ? persistErr : new Error(String(persistErr)),
              )
            }
          }

          return { txHash, offchainOutput }
        },
        flowKind,
        {
          operationId: opId,
          onScopeEntered: () => {
            provingScopeEntered = true
          },
        },
      )

      if (scopeResult instanceof ParkSentinel) {
        return {
          status: "parked",
          parkedProveKey: scopeResult.parkedProveKey,
        } as unknown as SendReturn<W>
      }

      const { txHash, offchainOutput } = scopeResult

      if (proveTxPerfLogs && buckets) {
        const { sim, witgen, prove } = buckets.snapshot()
        const t_total_ms = Date.now() - t_total_start
        this.log.info(
          `[Perf][ProveTx] pre_prove=${pre_prove_ms}ms sim=${sim}ms witgen=${witgen}ms prove=${prove}ms total=${t_total_ms}ms`,
        )
      }

      if (opts.wait === NO_WAIT) {
        return { txHash, ...offchainOutput } as SendReturn<W>
      }

      const waitOpts = typeof opts.wait === "object" ? opts.wait : undefined
      const receipt = await waitForTx(this.aztecNode, txHash, {
        ...this.defaultWaitOpts,
        ...waitOpts,
      })
      provingProgress.emitStageComplete(ProvingStage.Mining, opId)

      if (receipt.isMined() && receipt.debugLogs?.length) {
        await displayDebugLogs(receipt.debugLogs, this.getContractName.bind(this))
      }

      return { receipt, ...offchainOutput } as SendReturn<W>
    } catch (err) {
      // A prelude AbortError has no context to terminalize.
      if ((err as Error)?.name === "AbortError") {
        if (provingScopeEntered) {
          provingProgress.emitTerminalState({
            state: "cancelled-local",
            kind: flowKind,
            operationId: opId,
          })
        }
      } else {
        provingProgress.emitReset()
      }
      throw err
    } finally {
      // Also covers a `wait`-ful caller's `waitForTx`; mobile sends NO_WAIT.
      releaseAnchorPin()
      buckets?.unsubscribe()
    }
  }

  // ────────────────────────────────────────────────────────────────────────
  // Cancel + suspend/resume primitives
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Run `fn` in a fresh `ProvingOperationContext`. Throws `LocalProvingInFlight` if one is already
   * registered. The context is cleared on exit unless the scope was suspended; then the parked
   * slot owns it (cleared by the fast path or `discardParkedProve`).
   */
  public async withProvingScope<T>(
    fn: (ctx: ProvingOperationContext) => Promise<T>,
    kind: TxKind,
    opts?: { operationId?: string; onScopeEntered?: () => void },
  ): Promise<T> {
    const ctx: ProvingOperationContext = {
      abortController: new AbortController(),
      operationId: opts?.operationId ?? _nextOperationId(kind),
      kind,
      state: "active",
      submitStarted: false,
    }
    provingProgress.registerOperationContext(ctx)
    // Before `fn`: an AbortError from the registered-but-not-running window is scope-entered too.
    opts?.onScopeEntered?.()
    try {
      return await fn(ctx)
    } finally {
      const live = provingProgress.getCurrentOperationContext()
      if (live && live.operationId === ctx.operationId && live.state !== "suspended") {
        provingProgress.clearOperationContext()
      }
    }
  }

  /**
   * Prove a Cancel for an in-flight tx from its persisted `PendingTxRecord`. Submission is the
   * caller's (`TxLifecycleService`). Skips only on positive mined evidence; every other receipt
   * shape or RPC error proceeds, since the node may not have seen the original yet.
   */
  public async proveCancel(
    originalTxHash: string,
  ): Promise<{ skipped: "already-mined" } | { provenCancelTx: ProvenTx; cancelTxHash: string }> {
    // `undefined` covers both never-stored and TTL-expired: "too old to cancel".
    const record = await this.pendingTxStore.get(originalTxHash)
    if (!record) {
      throw new Error("NoPendingTxRecord")
    }

    try {
      const receipt = await this.aztecNode.getTxReceipt(originalTxHash as any)
      if (receipt?.isMined?.() === true) {
        return { skipped: "already-mined" }
      }
    } catch {
      // Not mined yet as far as we know; continue.
    }

    // Mempool replace-by-fee gates on `min(maxFee, maxPriority)`. Scaling an empty priority keeps
    // it at 0 and the replacement is rejected, so pin it to the bumped max.
    const CANCEL_FEE_MULTIPLIER = 2.5
    const originalFee = record.feeOptions
    const bumpedMaxFees = originalFee.gasSettings.maxFeesPerGas.mul(CANCEL_FEE_MULTIPLIER)
    const bumpedGasSettings = GasSettings.from({
      gasLimits: originalFee.gasSettings.gasLimits,
      teardownGasLimits: originalFee.gasSettings.teardownGasLimits,
      maxFeesPerGas: bumpedMaxFees,
      maxPriorityFeesPerGas: originalFee.gasSettings.maxPriorityFeesPerGas.isEmpty()
        ? bumpedMaxFees
        : originalFee.gasSettings.maxPriorityFeesPerGas.mul(CANCEL_FEE_MULTIPLIER),
    })
    const bumpedFee: FeeOptions = {
      ...originalFee,
      gasSettings: bumpedGasSettings,
    }

    if (!this.masterKeyProvider) {
      throw new Error("MasterKeyProviderRequired")
    }
    const ovsk = await this.masterKeyProvider.getOvsk()
    const tsk = await this.masterKeyProvider.getTsk()

    // The persisted `feeSetupCall` stands in for `walletFeePaymentMethod`, dropped at encode time.
    const chainInfo = await this.getChainInfo()
    const txRequest = await buildCancelTxRequest({
      from: record.from,
      txNonce: record.txNonce,
      fee: bumpedFee,
      feeSetupCall: record.feeSetupCall,
      masterKey: { ovsk, tsk },
      chainInfo,
    })

    const txProvingResult = await this.withProvingScope(async () => {
      return await proveTxWithProgress(
        this.pxe,
        txRequest,
        {
          scopes: this.scopesFrom(record.from, [], undefined),
          // Cancel emits no balance note, so no sendMessagesAs override.
          senderForTags: this.senderForTagsFrom(record.from),
        },
        // Outside sendTx: owns its sync.
        { sync: true },
      )
    }, "cancel")

    const tx = await txProvingResult.toTx()
    const provenCancelTx = new ProvenTx(
      this.aztecNode,
      tx,
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
      this.defaultWaitOpts,
    )
    return {
      provenCancelTx,
      cancelTxHash: tx.getTxHash().toString(),
    }
  }

  /**
   * Prove a Speed Up for an in-flight tx: same entrypoint, same payload, same `tx_nonce` (so the
   * on-chain nullifier collides and the mempool keeps the higher fee), bumped fee. No UI caller;
   * exercised by the speedup sdk tests and kept for a future auto-retry. Submission is the
   * caller's. Same mined-probe semantics as `proveCancel`.
   */
  public async proveSpeedUp(
    originalTxHash: string,
    multiplier: 1.5 | 2 | 3,
  ): Promise<{ skipped: "already-mined" } | { provenSpeedUpTx: ProvenTx; speedUpTxHash: string }> {
    // Callers may pass through `as any`.
    if (multiplier !== 1.5 && multiplier !== 2 && multiplier !== 3) {
      throw new Error(
        `InvalidMultiplier: proveSpeedUp expects 1.5, 2, or 3; got ${String(multiplier)}`,
      )
    }

    const record = await this.pendingTxStore.get(originalTxHash)
    if (!record) {
      throw new Error("NoPendingTxRecord")
    }

    try {
      const receipt = await this.aztecNode.getTxReceipt(originalTxHash as any)
      if (receipt?.isMined?.() === true) {
        return { skipped: "already-mined" }
      }
    } catch {
      // Not mined yet as far as we know; continue.
    }

    // See proveCancel: an empty priority must be pinned to the bumped max.
    const originalFee = record.feeOptions
    const bumpedMaxFees = originalFee.gasSettings.maxFeesPerGas.mul(multiplier)
    const bumpedGasSettings = GasSettings.from({
      gasLimits: originalFee.gasSettings.gasLimits,
      teardownGasLimits: originalFee.gasSettings.teardownGasLimits,
      maxFeesPerGas: bumpedMaxFees,
      maxPriorityFeesPerGas: originalFee.gasSettings.maxPriorityFeesPerGas.isEmpty()
        ? bumpedMaxFees
        : originalFee.gasSettings.maxPriorityFeesPerGas.mul(multiplier),
    })
    const bumpedFee: FeeOptions = {
      ...originalFee,
      gasSettings: bumpedGasSettings,
    }

    const txRequest = await this.buildSpeedUpTxRequest(
      record.from,
      record.txNonce,
      record.executionPayload,
      bumpedFee,
      record.feeSetupCall,
    )

    const txProvingResult = await this.withProvingScope(async () => {
      return await proveTxWithProgress(
        this.pxe,
        txRequest,
        {
          scopes: this.scopesFrom(record.from, [], undefined),
          // TODO(paylink self-tag): a paylink-create speed-up re-tags (creator → paylink); the
          // record carries no sendMessagesAs or paylink scope. Harmless while UI-unreachable.
          senderForTags: this.senderForTagsFrom(record.from),
        },
        // Outside sendTx: owns its sync.
        { sync: true },
      )
    }, "speedup")

    const tx = await txProvingResult.toTx()
    const provenSpeedUpTx = new ProvenTx(
      this.aztecNode,
      tx,
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
      this.defaultWaitOpts,
    )
    return {
      provenSpeedUpTx,
      speedUpTxHash: tx.getTxHash().toString(),
    }
  }

  /**
   * Upstream's `createTxExecutionRequestFromPayloadAndFee` with an explicit `txNonce` and
   * `cancellable: true`. Pure builder over live payload + fee options.
   */
  private async buildSpeedUpTxRequest(
    from: AztecAddress,
    originalTxNonce: Fr,
    originalExecutionPayload: ExecutionPayload,
    bumpedFeeOptions: FeeOptions,
    persistedFeeSetupCall?: FunctionCall,
  ): Promise<TxExecutionRequest> {
    // The persisted payload is post-merge (`calls[0]` is the fee call, `feePayer` the FPC), so it
    // is reused as-is when no live `walletFeePaymentMethod` exists; merging a synthetic fee payload
    // onto it would duplicate the call and mix fee payers. The synthetic path only serves a
    // user-only persisted payload.
    const originalFirstCall = originalExecutionPayload.calls?.[0]
    const originalFeePayer = originalExecutionPayload.feePayer
    const persistedAlreadyHasFeeCall =
      originalFeePayer !== undefined &&
      originalFirstCall !== undefined &&
      originalFirstCall.to.equals(originalFeePayer)

    let feeExecutionPayload: ExecutionPayload | undefined =
      await bumpedFeeOptions.walletFeePaymentMethod?.getExecutionPayload()
    if (!feeExecutionPayload && persistedFeeSetupCall && !persistedAlreadyHasFeeCall) {
      feeExecutionPayload = new ExecutionPayload(
        [persistedFeeSetupCall],
        [],
        [],
        [],
        originalFeePayer ?? from,
      )
    }
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, originalExecutionPayload])
      : originalExecutionPayload
    const chainInfo = await this.getChainInfo()
    const fromAccount = await this.getAccountFromAddress(from)
    const executionOptions: DefaultAccountEntrypointOptions = {
      txNonce: originalTxNonce,
      cancellable: true,
      feePaymentMethodOptions:
        bumpedFeeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }
    return await fromAccount.createTxExecutionRequest(
      finalExecutionPayload,
      bumpedFeeOptions.gasSettings,
      chainInfo,
      executionOptions,
    )
  }

  /**
   * Hard-abort the active local prove (in-flow modal Cancel). A suspended prove is left alone. Once
   * `submitStarted`, returns 'too-late' without firing: nothing between `aztecNode.sendTx` and
   * `persistPendingRecord` checks the signal, and the caller must skip its CANCELLED writeback.
   */
  public requestLocalCancel(): { phase: RequestLocalCancelPhase } {
    const ctx = provingProgress.getCurrentOperationContext()
    if (!ctx) return { phase: "no-active-prove" }
    if (ctx.state === "suspended") return { phase: "suspended-no-op" }
    if (ctx.submitStarted) return { phase: "too-late" }
    provingProgress.emitCancelRequested(ctx.operationId)
    ctx.abortController.abort()
    return { phase: "aborted-local" }
  }

  /**
   * Park the in-flight prove without aborting it; `sendTx` returns `{ status: 'parked' }` at once
   * and the prove lands on `this.parkedProve` for retap reuse. Throws `ParkedProveExists` if a slot
   * is alive; call `discardParkedProve` first.
   */
  public suspendCurrentProve(opts: { inputFingerprint: string }): {
    phase: SuspendCurrentProvePhase
  } {
    const ctx = provingProgress.getCurrentOperationContext()
    if (!ctx) return { phase: "no-active-prove" }

    if (this.parkedProve !== undefined) {
      throw new Error("ParkedProveExists")
    }

    if (ctx.submitStarted) {
      return { phase: "too-late" }
    }

    const pending = this._pendingSuspendMarker
    if (!pending || pending.operationId !== ctx.operationId) {
      // Scope has not reached the prove yet, or already finished it: no promise to capture.
      return { phase: "no-active-prove" }
    }

    const owningOperationId = ctx.operationId
    // Replacement legs never park.
    if (ctx.kind === "cancel" || ctx.kind === "speedup") {
      return { phase: "no-active-prove" }
    }
    const owningKind: OriginalFlowKind = ctx.kind
    this.parkedProve = {
      key: pending.canonicalKey,
      inputFingerprint: opts.inputFingerprint,
      kind: owningKind,
      promise: pending.promise,
      payload: pending.payload,
      feeOptions: pending.feeOptions,
      txNonce: pending.txNonce,
      operationId: owningOperationId,
      suspendedAt: Date.now(),
      status: "pending",
    }
    // Identity-guarded: a discarded or replaced slot is left alone. Both branches attached so an
    // orphaned rejection is never `unhandledrejection`.
    pending.promise.then(
      (provenTx) => {
        const slot = this.parkedProve
        if (!slot || slot.operationId !== owningOperationId) return
        slot.status = "ready"
        slot.provenTx = provenTx
        provingProgress.emitParkedProveStatus("ready")
      },
      (error) => {
        const slot = this.parkedProve
        if (!slot || slot.operationId !== owningOperationId) return
        slot.status = "failed"
        slot.error = error
        provingProgress.emitParkedProveStatus("failed")
      },
    )
    // So a stray `requestLocalCancel` is a no-op instead of killing the parked prove.
    provingProgress.setOperationContextState("suspended")

    pending.onSuspend(pending.canonicalKey)

    return { phase: "parked" }
  }

  /**
   * Idempotent walk-away cleanup: clears the slot and the operation context. An orphaned prove
   * finishes silently; its identity-guarded callbacks no-op.
   */
  public discardParkedProve(): void {
    if (this.parkedProve === undefined) return
    this.parkedProve = undefined
    provingProgress.clearOperationContext()
    provingProgress.emitParkedProveStatus("none")
  }

  public parkedProveStatus(): ParkedProveStatusValue {
    return this.parkedProve?.status ?? "none"
  }

  /** Hash-only compare; no fee or payload re-derivation. Safe on every render. */
  public matchesParkedProve(currentInputs: ParkedProveInputs): boolean {
    if (this.parkedProve === undefined) return false
    return (
      ObsidionWallet.computeInputFingerprint(currentInputs) === this.parkedProve.inputFingerprint
    )
  }

  /**
   * For the resume watchdog: AppState 'active' with a prove pending too long means iOS suspended
   * the JS thread and killed it. No-op unless pending.
   */
  public markParkedProveFailed(reason: string): void {
    const slot = this.parkedProve
    if (!slot) return
    if (slot.status !== "pending") return
    slot.status = "failed"
    slot.error = new Error(reason)
    provingProgress.emitParkedProveStatus("failed")
  }

  /** The `kind` tag leads, so flows with identical numeric inputs never collide. */
  public static computeInputFingerprint(inputs: ParkedProveInputs): string {
    const tagged: Record<string, string | number> = {
      _tag: "obsidion.cancel.inputFingerprint.v1",
      kind: inputs.kind,
      feeMethodKind: inputs.feeMethodKind,
    }
    switch (inputs.kind) {
      case "send":
        tagged.recipient = inputs.recipient.toString()
        tagged.amount = String(inputs.amount)
        tagged.asset = inputs.assetAddress.toString()
        tagged.note = inputs.note ?? ""
        break
      case "withdraw":
        tagged.recipient = inputs.recipient.toLowerCase()
        tagged.amount = String(inputs.amount)
        tagged.tokenSymbol = inputs.tokenSymbol
        tagged.recipientAlias = inputs.recipientAlias ?? ""
        break
      case "paylink-create":
        tagged.flavor = inputs.flavor
        tagged.amount = String(inputs.amount)
        tagged.expirationDays = inputs.expirationDays
        tagged.validationValue = inputs.validationValue ?? ""
        break
    }
    return sha256(Buffer.from(JSON.stringify(tagged), "utf8")).toString("hex")
  }

  // ────────────────────────────────────────────────────────────────────────
  // sendTx helpers
  // ────────────────────────────────────────────────────────────────────────

  /**
   * Written by the scope body before awaiting the prove, so `suspendCurrentProve` can capture the
   * in-flight promise and key inputs. Lives only for the scope; the parked slot is `parkedProve`.
   */
  private _pendingSuspendMarker:
    | {
        operationId: string
        promise: Promise<TxProvingResult>
        payload: ExecutionPayload
        feeOptions: FeeOptions
        txNonce: Fr
        canonicalKey: string
        alreadySubmitted: boolean
        onSuspend: (parkedKey: string) => void
      }
    | undefined

  /**
   * On key match, drains the parked promise, submits and persists; slot and context are always
   * cleared in `finally`. Returns `undefined` to fall through to the normal path.
   */
  private async tryParkedFastPath<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    feeOptions: FeeOptions,
    opts: SendOptions<W> & {
      operationId?: string
      kind?: OriginalFlowKind
      isCancelled?: () => boolean
    },
  ): Promise<SendReturn<W> | undefined> {
    if (this.parkedProve === undefined) return undefined

    // A failed prove is never re-awaited.
    if (this.parkedProve.status === "failed") {
      this.discardParkedProve()
      return undefined
    }

    // Candidate key with the parked txNonce: a match implies every other input matches.
    const slotUnderCheck = this.parkedProve
    let parkedKeyCheck: { txRequest: TxExecutionRequest; canonicalKey: string }
    try {
      parkedKeyCheck = await this.buildSendRequest(
        executionPayload,
        opts.from,
        feeOptions,
        slotUnderCheck.txNonce,
        opts.isCancelled,
      )
    } catch (err) {
      // This signs a passkey before the try/finally below; any throw (cancel guard, node error,
      // dismissed sheet) would strand the slot and its suspended context, and the next
      // cancel/speed-up would hit `LocalProvingInFlight` with no self-heal. Identity-guarded.
      if (this.parkedProve === slotUnderCheck) {
        this.discardParkedProve()
      }
      throw err
    }
    const currentKey = parkedKeyCheck.canonicalKey

    if (currentKey !== this.parkedProve.key) {
      this.discardParkedProve()
      return undefined
    }

    const parked = this.parkedProve
    provingProgress.setOperationContextState("active")
    // The suspended scope's context is still registered; reuse its `submitStarted`. If missing,
    // proceed without the suspend-veto guard.
    const submitCtx = provingProgress.getCurrentOperationContext()
    try {
      const provenTx = await parked.promise
      // A parked prove never reached the normal path's guard.
      assertProvenGasWithinLimits(
        provenTx.publicInputs.gasUsed,
        parked.feeOptions.gasSettings.gasLimits,
        "Parked prove: gas limits came from the original sendTx's estimation (plus any finalize deltas).",
      )
      const offchainOutput = extractOffchainOutput(
        provenTx.getOffchainEffects(),
        provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp,
      )
      const tx = await provenTx.toTx()
      const txHash = tx.getTxHash()

      // Same op id as the original scope so the row tracks one lifecycle through park → resume.
      provingProgress.emitStageStart(ProvingStage.Mining, submitCtx?.operationId, txHash.toString())
      if (submitCtx) submitCtx.submitStarted = true
      try {
        try {
          await this.aztecNode.sendTx(tx).catch((err) => {
            throw this.contextualizeError(err, inspect(tx))
          })
        } catch (sendErr) {
          if (submitCtx) submitCtx.submitStarted = false
          throw sendErr
        }

        // submitStarted stays true across persist so the suspend-veto window stays closed.
        try {
          // TODO(paylink self-tag): same gap as the normal-path persist.
          await this.persistPendingRecord({
            txHash: txHash.toString(),
            txNonce: parked.txNonce,
            from: opts.from === NO_FROM ? AztecAddress.ZERO : opts.from,
            executionPayload: parked.payload,
            feeOptions: parked.feeOptions,
            kind: parked.kind,
            kernelExpirationTimestamp: provenTx.publicInputs.expirationTimestamp,
          })
        } catch (persistErr) {
          throw new SubmittedPendingRecordPersistError(
            txHash.toString(),
            persistErr instanceof Error ? persistErr : new Error(String(persistErr)),
          )
        }
      } finally {
        if (submitCtx) submitCtx.submitStarted = false
      }

      if (opts.wait === NO_WAIT) {
        return { txHash, ...offchainOutput } as SendReturn<W>
      }

      const waitOpts = typeof opts.wait === "object" ? opts.wait : undefined
      const receipt = await waitForTx(this.aztecNode, txHash, {
        ...this.defaultWaitOpts,
        ...waitOpts,
      })
      provingProgress.emitStageComplete(ProvingStage.Mining, submitCtx?.operationId)
      if (receipt.isMined() && receipt.debugLogs?.length) {
        await displayDebugLogs(receipt.debugLogs, this.getContractName.bind(this))
      }
      return { receipt, ...offchainOutput } as SendReturn<W>
    } finally {
      // Otherwise a failed fast path leaks the slot and context, and the next send sees
      // `LocalProvingInFlight`.
      this.parkedProve = undefined
      provingProgress.clearOperationContext()
    }
  }

  /**
   * Shared by the parked-key check and the normal path, so one encoding drives both the key match
   * and the real `txRequest`. NO_FROM delegates to upstream (nothing to pin or park) and returns
   * the unparked sentinel. The account path mirrors upstream with an explicit `txNonce` (upstream
   * hard-codes `Fr.random()`) and the pre-sign `isCancelled` guard.
   *
   * The key is `jsonStringify` over a tagged (payload, feeOptions, txNonce) envelope. Not
   * consensus-critical; only parked-prove reuse depends on it.
   */
  private async buildSendRequest(
    executionPayload: ExecutionPayload,
    from: AztecAddress | typeof NO_FROM,
    feeOptions: FeeOptions,
    txNonce: Fr,
    isCancelled?: () => boolean,
  ): Promise<{ txRequest: TxExecutionRequest; canonicalKey: string }> {
    if (from === NO_FROM) {
      const txRequest = await super.createTxExecutionRequestFromPayloadAndFee(
        executionPayload,
        NO_FROM,
        feeOptions,
      )
      return { txRequest, canonicalKey: NO_FROM_UNPARKED_KEY }
    }

    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const finalExecutionPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload
    const chainInfo = await this.getChainInfo()

    const fromAccount = await this.getAccountFromAddress(from)
    // `isCancelled` is a runtime field `ObsidionAccountEntrypoint` reads via `AlphaEntrypointOptions`.
    // It is not part of the canonical key.
    const executionOptions: DefaultAccountEntrypointOptions & { isCancelled?: () => boolean } = {
      txNonce,
      cancellable: this.cancellableTransactions,
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
      isCancelled,
    }
    const txRequest = await fromAccount.createTxExecutionRequest(
      finalExecutionPayload,
      feeOptions.gasSettings,
      chainInfo,
      executionOptions,
    )

    const canonicalEnvelope = {
      _tag: "obsidion.cancel.canonicalKey.v1",
      executionPayload: finalExecutionPayload,
      feeOptions,
      txNonce: txNonce.toString(),
    }
    const canonicalKey = sha256(Buffer.from(jsonStringify(canonicalEnvelope), "utf8")).toString(
      "hex",
    )

    return { txRequest, canonicalKey }
  }

  /**
   * `expiresAtMs` = kernel `expirationTimestamp` capped at 24h; once the kernel expiry lapses the
   * tx is dead on chain and the record (and its Cancel affordance) must go too. Missing or absurd
   * kernel values fall back to the cap.
   */
  private async persistPendingRecord(params: {
    txHash: string
    txNonce: Fr
    from: AztecAddress
    executionPayload: ExecutionPayload
    feeOptions: FeeOptions
    kind: TxKind
    /** Kernel `expirationTimestamp`, UInt64 seconds since epoch. */
    kernelExpirationTimestamp?: bigint
  }): Promise<void> {
    const submittedAt = Date.now()
    const MAX_TX_LIFETIME_MS = 24 * 60 * 60 * 1000
    const ceilingMs = submittedAt + MAX_TX_LIFETIME_MS

    let expiresAtMs = ceilingMs
    const kernelSeconds = params.kernelExpirationTimestamp
    if (kernelSeconds !== undefined && kernelSeconds > 0n) {
      const kernelMs = Number(kernelSeconds) * 1000
      if (Number.isFinite(kernelMs) && kernelMs > 0) {
        expiresAtMs = Math.min(kernelMs, ceilingMs)
      }
    }

    // aztec.js merges the fee payment method's payload in before `wallet.sendTx`, so the FPC fee
    // call is `calls[0]` whenever its target equals `feePayer`; `walletFeePaymentMethod` is always
    // undefined here. Otherwise (no FPC) `feeSetupCall` stays undefined.
    let feeSetupCall: FunctionCall | undefined
    const firstCall = params.executionPayload.calls?.[0]
    const feePayer = params.executionPayload.feePayer
    if (firstCall && feePayer && firstCall.to.equals(feePayer)) {
      feeSetupCall = firstCall
    }

    const record: PendingTxRecord = {
      txHash: params.txHash,
      txNonce: params.txNonce,
      from: params.from,
      executionPayload: params.executionPayload,
      feeOptions: params.feeOptions,
      expiresAtMs,
      submittedAt,
      kind: params.kind,
      feeSetupCall,
    }
    await this.pendingTxStore.create(record)
  }

  // ────────────────────────────────────────────────────────────────────────
  // Kernelless-simulation stubs
  //
  // Each registered account's class is re-pointed to a stub in `SimulationOverrides`, so PXE
  // dispatches the entrypoint against stripped validation and (with `skipKernels: true`) skips the
  // signature circuit. Stubs: our `ObsidionAccountAlphaSimulated` for alpha (Noir source under
  // `packages/contracts/contracts/alpha/alpha_account_simulated/`), upstream's schnorr and ecdsa
  // stubs for the rest.
  // ────────────────────────────────────────────────────────────────────────

  private stubClassIds: Map<AlphaAccountType, Fr> = new Map()

  private stubArtifacts: Map<AlphaAccountType, ContractArtifact> = new Map()

  /** Single-flight so concurrent first simulations do not each register every stub. */
  private stubClassesInitPromise: Promise<void> | undefined

  /** Registers the stub artifacts with PXE and caches their class ids. Idempotent; lazy. */
  protected async initStubClasses(): Promise<void> {
    if (this.stubClassIds.size > 0) return
    if (this.stubClassesInitPromise) return this.stubClassesInitPromise

    this.stubClassesInitPromise = (async () => {
      // Alpha and alpha-test share the artifact: they differ only in signature scheme.
      const alphaArtifact = await getSimulatedAlphaAccountArtifact()
      await this.pxe.registerContractClass(alphaArtifact)
      const { id: alphaId } = await getContractClassFromArtifact(alphaArtifact)
      this.stubArtifacts.set("alpha", alphaArtifact)
      this.stubClassIds.set("alpha", alphaId)

      const schnorrArtifact = await getStubSchnorrAccountContractArtifact()
      await this.pxe.registerContractClass(schnorrArtifact)
      const { id: schnorrId } = await getContractClassFromArtifact(schnorrArtifact)
      this.stubArtifacts.set("schnorr", schnorrArtifact)
      this.stubClassIds.set("schnorr", schnorrId)

      const ecdsaArtifact = await getStubEcdsaAccountContractArtifact()
      await this.pxe.registerContractClass(ecdsaArtifact)
      const { id: ecdsaId } = await getContractClassFromArtifact(ecdsaArtifact)
      this.stubArtifacts.set("ecdsasecp256k1", ecdsaArtifact)
      this.stubArtifacts.set("ecdsasecp256r1", ecdsaArtifact)
      this.stubClassIds.set("ecdsasecp256k1", ecdsaId)
      this.stubClassIds.set("ecdsasecp256r1", ecdsaId)
    })()

    try {
      await this.stubClassesInitPromise
    } catch (err) {
      // Let the next caller retry instead of poisoning the cache.
      this.stubClassesInitPromise = undefined
      throw err
    }
  }

  /**
   * Overrides for the tagged accounts among `addresses` only. Non-account scopes (e.g. paylink
   * contracts) lack the entrypoint selectors and would fail mid-simulation; addresses PXE does not
   * know yet (first-tx setup) are skipped so the simulation still runs.
   */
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

  /** Stub `BaseAccount` for the address's tagged type, so the caller just calls `createTxExecutionRequest`. */
  protected async createStubAccount(from: AztecAddress): Promise<BaseAccount> {
    const realAccount = await this.getAccountFromAddress(from)
    const completeAddress = realAccount.getCompleteAddress()
    const type = this.accountTypes.get(from.toString()) ?? "alpha"

    if (type === "alpha") {
      const nodeInfo = await this.node.getNodeInfo()
      const stubAuth = new StubAlphaAuthProvider()
      const entrypoint = new ObsidionAccountEntrypoint(
        from,
        stubAuth,
        nodeInfo.l1ChainId,
        nodeInfo.rollupVersion,
      )
      return new BaseAccount(entrypoint, stubAuth, completeAddress)
    }
    if (type === "schnorr") {
      return createStubSchnorrAccount(completeAddress)
    }
    return createStubEcdsaAccount(completeAddress)
  }
}
