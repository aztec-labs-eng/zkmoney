import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FPCPaymentType,
  getFPCContractName,
  ContractName,
} from "@obsidion/contracts"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
import { ObsidionAccount } from "./alpha/account/ObsidionAccount.js"
import {
  ObsidionAccountContractManager,
  AlphaContractManagerOptions,
} from "./alpha/account/ObsidionAccountContractManager.js"
import { AlphaAuthProvider } from "./alpha/auth/AlphaAuthProvider.js"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { Aliased, ContractInitializationStatus, TxSimulationResultWithAppOffset } from "@aztec/aztec.js/wallet"
import { Account, NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SendInteractionOptions, SimulateInteractionOptions } from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { ContractArtifact, FunctionCall } from "@aztec/stdlib/abi"
import { createTxFromPublicCalls, FEE_MULTIPLIER } from "../utils/index.js"
import { AccountFeePaymentMethodOptions, type DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ObsidionFeeJuicePaymentMethod,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
} from "../feePaymentMethod/index.js"
import { Visibility } from "@obsidion/core/constants"
import { ClientFeeService } from "../services/ClientFeeService.js"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  PerfBucketAccumulator,
  proveTxWithProgress,
  readPerfLogFlag,
} from "./proving-progress-helpers.js"
import {
  type InteractionWaitOptions,
  NO_WAIT,
  type SendReturn,
  extractOffchainOutput,
} from "@aztec/aztec.js/contracts"
import type { SendOptions } from "@aztec/aztec.js/wallet"
import { waitForTx } from "@aztec/aztec.js/node"
import { displayDebugLogs } from "@aztec/pxe/client/lazy"
import { inspect } from "util"

export type CreateObsidionAccountWalletOptions = {
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

export interface FeePaymentOptions {
  visibility?: Visibility
  fpcPaymentType?: FPCPaymentType
  gasSettings?: GasSettings
}

/**
 * ObsidionWallet for the alpha (non-modular) account system.
 * No authenticator/recovery service registries -- auth is handled by AlphaAuthProvider.
 */
export class ObsidionWallet extends BaseWallet {
  public accounts: Map<string, Account> = new Map()
  public feeService: ClientFeeService | null = null

  constructor(public pxe: PXE, public node: AztecNode) {
    super(pxe, node)
  }

  /**
   * Set the fee service that decides which fee payment method to use.
   * When set, getDefaultSendOptions delegates to the FeeService
   * (SponsorZk default, Quote fallback) before falling through to
   * the default SPONSOR_FPC path.
   */
  setFeeService(service: ClientFeeService | null): void {
    this.feeService = service
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
  ): Promise<ObsidionWallet> {
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      ...overridePXEConfig,
    })
    const l1Contracts = await node.getL1ContractAddresses()
    const rollupAddress = l1Contracts.rollupAddress
    // Honor caller-provided dataDirectory (e.g. tests that want isolation);
    // default to the rollup-keyed path so prod restarts reuse the cache.
    pxeConfig.dataDirectory = pxeConfig.dataDirectory ?? `pxe-${rollupAddress}`

    const pxe = await createPXELazy(node, pxeConfig, options)
    return new ObsidionWallet(pxe, node)
  }

  static async createWithPXE(pxe: PXE, node: AztecNode): Promise<ObsidionWallet> {
    return new ObsidionWallet(pxe, node)
  }

  protected addAccount(address: AztecAddress, account: Account): void {
    this.accounts.set(address.toString(), account)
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
    const contractService = ContractService.getInstance()
    const gas = options?.gasSettings || (await this.getGasSettings())

    const paymentType = options?.fpcPaymentType ?? FPCPaymentType.SPONSOR_FPC

    // Commented out for now as we wait for app attest working
    // 1. Try FeeService (SponsorZk → Quote fallback)
    if (this.feeService && paymentType === FPCPaymentType.SPONSOR_FPC) {
      const fpcAddress = await contractService.getContractAddress(
        getFPCContractName(FPCPaymentType.OBSIDION_FPC),
      )
      if (fpcAddress) {
        try {
          const paymentMethod = await this.feeService.getFeePaymentMethod(
            from,
            fpcAddress,
            this,
            gas,
          )
          return { from, fee: { paymentMethod } }
        } catch (err) {
          console.warn("[Wallet] FeeService failed, falling back to default:", err)
        }
      }
    }

    // 2. Default path: SPONSOR_FPC or token FPC (USDC/EURC)
    const contractName = getFPCContractName(paymentType)
    const fpcAddress = await contractService.getContractAddress(contractName)
    console.log(
      `[Wallet] FPC address for ${contractName}: ${fpcAddress?.toString().slice(0, 10)}...`,
    )

    if (!fpcAddress) {
      throw new Error(`FPC address not found for payment type: ${paymentType}`)
    }

    let paymentMethod: FeePaymentMethod
    console.log(`[Wallet] Using default path: paymentType=${paymentType}`)
    if (paymentType === FPCPaymentType.SPONSOR_FPC) {
      paymentMethod = new ObsidionFeeJuicePaymentMethod(fpcAddress, gas)
    } else {
      const visibility = options?.visibility ?? Visibility.PUBLIC
      if (visibility === Visibility.PRIVATE) {
        paymentMethod = new PrivateFeePaymentMethod(fpcAddress, from, this, gas)
      } else {
        paymentMethod = new PublicFeePaymentMethod(fpcAddress, from, this, gas)
      }
    }

    return {
      from,
      fee: { paymentMethod },
    }
  }

  protected async getGasSettings(): Promise<GasSettings> {
    const minFees = await this.node.getCurrentMinFees()
    const maxFeesPerGas = minFees.mul(FEE_MULTIPLIER)
    const settings = GasSettings.fallback({ maxFeesPerGas })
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

  async simulatePublicCalls(calls: FunctionCall[]): Promise<Fr[][]> {
    if (calls.length === 0) {
      return []
    }

    const nodeInfo = await this._getCachedNodeInfo()
    const tx = await createTxFromPublicCalls(nodeInfo, calls)
    const result = await this.node.simulatePublicCalls(tx, true)
    const returnValues = result.publicReturnValues.map((x) => x.values ?? [])
    return returnValues
  }

  async simulatePublicCall(call: FunctionCall): Promise<Fr | undefined>
  async simulatePublicCall(call: FunctionCall, returnType: "fr"): Promise<Fr | undefined>
  async simulatePublicCall(call: FunctionCall, returnType: "bool"): Promise<boolean>
  async simulatePublicCall(call: FunctionCall, returnType: "address"): Promise<AztecAddress>
  async simulatePublicCall(call: FunctionCall, returnType: "bigint"): Promise<bigint>
  async simulatePublicCall(
    call: FunctionCall,
    returnType?: "fr" | "bool" | "address" | "bigint",
  ): Promise<Fr | undefined | boolean | AztecAddress | bigint> {
    const result = await this.simulatePublicCalls([call])
    const value = result[0]?.[0]

    switch (returnType) {
      case "bool":
        return value?.toBigInt() !== 0n
      case "address":
        if (!value) throw new Error("Failed to get address from public call")
        return AztecAddress.fromField(value)
      case "bigint":
        return value?.toBigInt() ?? 0n
      case "fr":
      default:
        return value
    }
  }

  override async simulateTx(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
  ): Promise<TxSimulationResultWithAppOffset> {
    if (opts.from === NO_FROM) {
      throw new Error("ObsidionWallet.simulateTx does not support NO_FROM — use a concrete AztecAddress")
    }
    const feeOptions = await this.completeFeeOptions({
      from: opts.from,
      feePayer: executionPayload.feePayer,
      gasSettings: opts.fee?.gasSettings,
      forEstimation: !!opts.fee?.estimateGas,
    })

    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const executionOptions: DefaultAccountEntrypointOptions = {
      txNonce: Fr.random(),
      cancellable: this.cancellableTransactions,
      feePaymentMethodOptions:
        feeOptions.accountFeePaymentMethodOptions ?? AccountFeePaymentMethodOptions.EXTERNAL,
    }

    const finalPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload

    const realAccount = await this.getAccountFromAddress(opts.from)
    const txRequest = await realAccount.createTxExecutionRequest(
      finalPayload,
      feeOptions.gasSettings,
      await this.getChainInfo(),
      executionOptions,
    )

    const result = await this.pxe.simulateTx(txRequest, {
      simulatePublic: true,
      skipTxValidation: true,
      skipFeeEnforcement: true,
      scopes: this.scopesFrom(opts.from),
    })

    const appCallOffset = (feeExecutionPayload?.calls.length ?? 0) + 1
    return TxSimulationResultWithAppOffset.fromResultAndOffset(result, appCallOffset)
  }

  /**
   * Override sendTx to drive provingProgress events at the wallet boundary.
   *
   * Emit positions (intentional):
   *   - emitReset() at entry — clears stale state from a prior tx.
   *   - emitStageStart(Simulating) immediately before pxe.proveTx (inside proveTxWithProgress).
   *     Simulating complete + Witgen / Proving fire from BBRNPrivateKernelProver (mobile) or do
   *     not fire at all (backend/web — partial progression is intentional).
   *   - emitStageStart(Mining) AFTER provenTx.toTx() but BEFORE aztecNode.sendTx so the toast
   *     only flips to Mining when the wallet is about to actually submit.
   *
   * Subscribe-before-emit + try/finally guarantees PerfBucketAccumulator unsubscribes on every
   * exit path. Stable handler refs (bound once in the accumulator's constructor) make off()
   * identity comparison work.
   */
  override async sendTx<W extends InteractionWaitOptions = undefined>(
    executionPayload: ExecutionPayload,
    opts: SendOptions<W>,
  ): Promise<SendReturn<W>> {
    const proveTxPerfLogs = readPerfLogFlag()
    provingProgress.emitReset()

    const buckets = proveTxPerfLogs ? new PerfBucketAccumulator() : null
    buckets?.subscribe()
    const t_total_start = Date.now()

    try {
      const t_pre_prove_start = Date.now()

      let estimatedGasLimits: Gas | undefined
      if (executionPayload.feePayer && !executionPayload.feePayer.isZero()) {
        const minFees = await this.node.getCurrentMinFees()
        const estimationFeeOptions = await this.completeFeeOptions({
          from: opts.from,
          feePayer: executionPayload.feePayer,
          gasSettings: { maxFeesPerGas: minFees },
          forEstimation: true,
        })
        const estimationTxRequest = await this.createTxExecutionRequestFromPayloadAndFee(
          executionPayload,
          opts.from,
          estimationFeeOptions,
        )
        const simResult = await this.pxe.simulateTx(estimationTxRequest, {
          simulatePublic: true,
          skipTxValidation: true,
          skipFeeEnforcement: true,
          scopes: this.scopesFrom(opts.from),
        })

        const { totalGas } = simResult.gasUsed

        const fallback = GasSettings.fallback({
          maxFeesPerGas: await this.node.getCurrentMinFees(),
        })
        estimatedGasLimits = new Gas(
          totalGas.daGas || fallback.gasLimits.daGas,
          totalGas.l2Gas || fallback.gasLimits.l2Gas,
        )
        this.log.debug(
          `Gas estimation: simulated da=${totalGas.daGas} l2=${totalGas.l2Gas}, ` +
            `using da=${estimatedGasLimits.daGas} l2=${estimatedGasLimits.l2Gas}`,
        )
      }

      const feeOptions = await this.completeFeeOptions({
        from: opts.from,
        feePayer: executionPayload.feePayer,
        gasSettings: estimatedGasLimits
          ? { gasLimits: estimatedGasLimits }
          : opts.fee?.gasSettings,
      })
      const txRequest = await this.createTxExecutionRequestFromPayloadAndFee(
        executionPayload,
        opts.from,
        feeOptions,
      )
      const pre_prove_ms = Date.now() - t_pre_prove_start

      const provenTx = await proveTxWithProgress(
        this.pxe,
        txRequest,
        this.scopesFrom(opts.from, opts.additionalScopes),
        { perfLog: proveTxPerfLogs, logger: this.log },
      )

      const offchainOutput = extractOffchainOutput(
        provenTx.getOffchainEffects(),
        provenTx.publicInputs.constants.anchorBlockHeader.globalVariables.timestamp,
      )
      const tx = await provenTx.toTx()
      const txHash = tx.getTxHash()
      if (await this.aztecNode.getTxEffect(txHash)) {
        throw new Error(`A settled tx with equal hash ${txHash.toString()} exists.`)
      }

      provingProgress.emitStageStart(ProvingStage.Mining)
      this.log.debug(`Sending transaction ${txHash}`)
      await this.aztecNode.sendTx(tx).catch((err) => {
        throw this.contextualizeError(err, inspect(tx))
      })
      this.log.info(`Sent transaction ${txHash}`)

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
      const receipt = await waitForTx(this.aztecNode, txHash, waitOpts)
      provingProgress.emitStageComplete(ProvingStage.Mining)

      if (receipt.debugLogs?.length) {
        await displayDebugLogs(receipt.debugLogs, this.getContractName.bind(this))
      }

      return { receipt, ...offchainOutput } as SendReturn<W>
    } catch (err) {
      provingProgress.emitReset()
      throw err
    } finally {
      buckets?.unsubscribe()
    }
  }

  private static readonly NODE_INFO_CACHE_TTL_MS = 30_000
  private _nodeInfoPromise: Promise<{ info: any; blockHeader: any }> | null = null
  private _nodeInfoCacheExpiry = 0

  private async _getCachedNodeInfo(): Promise<{ info: any; blockHeader: any }> {
    const now = Date.now()
    if (this._nodeInfoPromise && now < this._nodeInfoCacheExpiry) {
      return this._nodeInfoPromise
    }
    this._nodeInfoPromise = (async () => {
      const info = await this.node.getNodeInfo()
      const blockHeader = (await this.node.getBlockHeader())!
      return { info, blockHeader }
    })()
    this._nodeInfoCacheExpiry = now + ObsidionWallet.NODE_INFO_CACHE_TTL_MS
    return this._nodeInfoPromise
  }
}
