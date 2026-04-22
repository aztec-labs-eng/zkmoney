import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import { ObsidionAuthenticatorService } from "../services/modules/auth/interfaces.js"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  FPCPaymentType,
  getFPCContractName,
} from "@obsidion/contracts"
import { publishContractClass } from "@aztec/aztec.js/deployment"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
// import { createPXE as createPXEServer } from "@aztec/pxe/server"
import { ObsidionAccount } from "./account/ObsidionAccount.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/index.js"
import { ObsidionAccountContractManager } from "./account/ObsidionAccountContractManager.js"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { Aliased, TxSimulationResultWithAppOffset } from "@aztec/aztec.js/wallet"
import { Account, NO_FROM } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SendInteractionOptions, SimulateInteractionOptions } from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { FunctionCall } from "@aztec/stdlib/abi"
import { createTxFromPublicCalls, FEE_MULTIPLIER, isNodeJS } from "../utils/index.js"
import type { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { AUTH_TYPE } from "../utils/types.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ObsidionFeeJuicePaymentMethod,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
} from "../feePaymentMethod/index.js"
import { Visibility } from "../utils/enums.js"

export type CreateObsidionAccountWalletOptions = {
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

/**
 * Options for fee payment configuration
 */
export interface FeePaymentOptions {
  /** Private or public fee payment (only used for non-sponsored FPCs) */
  visibility?: Visibility
  /** FPC payment type - defaults to SPONSOR_FPC */
  fpcPaymentType?: FPCPaymentType
  /** Custom gas settings - defaults to base fees * 1.5 */
  gasSettings?: GasSettings
}

/**
 * ObsidionWallet is a wallet that can be used to interact with the Obsidion protocol.
 * It extends BaseWallet for production-ready behavior.
 * It acts as a wrapper to the PXE and AztecNode.
 * It also serves as account factory and manager.
 * It also serves as authenticator service registry.
 */
export class ObsidionWallet extends BaseWallet {
  // Internal account registry (private for encapsulation)
  protected accounts: Map<string, Account> = new Map()
  // Service registry for authenticator services
  private authenticatorServices: Map<AUTH_TYPE, ObsidionAuthenticatorService> = new Map()
  // Service registry for recovery module services (opt-in)
  private recoveryServices: Map<string, unknown> = new Map()

  constructor(public pxe: PXE, public node: AztecNode) {
    super(pxe, node)
  }

  /**
   * Register an authenticator service for a specific auth type.
   * @param type - The auth type (e.g., AUTH_TYPE.ECDSA_K256)
   * @param service - The authenticator service implementation
   */
  public registerAuthenticatorService(
    type: AUTH_TYPE,
    service: ObsidionAuthenticatorService,
  ): void {
    this.authenticatorServices.set(type, service)
  }

  /**
   * Get the registered authenticator service for a specific auth type.
   * @param type - The auth type to look up
   * @returns The registered service, or undefined if not found
   */
  public getAuthenticatorService(type: AUTH_TYPE): ObsidionAuthenticatorService | undefined {
    return this.authenticatorServices.get(type)
  }

  /**
   * Register a recovery module service for a specific recovery type.
   * Recovery services are opt-in and not required for normal account usage.
   */
  public registerRecoveryService(type: string, service: unknown): void {
    this.recoveryServices.set(type, service)
  }

  public getRecoveryService<T>(type: string): T | undefined {
    return this.recoveryServices.get(type) as T | undefined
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
    pxeConfig.dataDirectory = `pxe-${rollupAddress}`

    // const pxe = isNodeJS()
    //   ? await createPXEServer(node, pxeConfig, options)
    //   : await createPXELazy(node, pxeConfig, options)

    const pxe = await createPXELazy(node, pxeConfig, options)
    return new ObsidionWallet(pxe, node)
  }

  static async createWithPXE(pxe: PXE, node: AztecNode): Promise<ObsidionWallet> {
    return new ObsidionWallet(pxe, node)
  }

  /**
   * Add a single account to the wallet's internal registry.
   * Use this for ObsidionAccount instances created via createObsidionAccount()
   * or getObsidionAccountWallet().
   *
   * Note: For bulk adding non-Obsidion accounts (e.g., standard Schnorr accounts for
   * deployer/FPC purposes), use setAccounts() instead.
   */
  protected addAccount(address: AztecAddress, account: Account): void {
    this.accounts.set(address.toString(), account)
  }

  /**
   * Create a new Obsidion account.
   *
   * After nuke-lazy refactor:
   * - Uses constant salt (DEFAULT_ACCOUNT_SALT)
   * - Sets pubkeyIndex to 0 for first tx (setup entrypoint)
   * - Account is initialized on first tx via entrypoint_setup
   */
  async createObsidionAccount(
    secretKey: Fr,
    authenticator: ObsidionAuthenticatorInterface,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    const { updateStatus } = options ?? {}
    updateStatus?.(`Crafting account...`)

    console.log("Creating obsidion account with params:", {
      secretKey: secretKey.toString(),
      authenticator: {
        type: authenticator.constructor.name,
      },
    })

    const accountContractManager = await ObsidionAccountContractManager.create(secretKey, true)

    console.log("accountContractManager address: ", accountContractManager.address.toString())

    // Set pubkey index to 0 for first tx (setup entrypoint installs at index 0)
    authenticator.setPubkeyIndex(0n)

    // Instantiate ObsidionAccountWalletWithKey
    const obsidionAccount = new ObsidionAccount(
      this,
      await accountContractManager.getCompleteAddress(),
      accountContractManager,
      authenticator,
      await this.node.getNodeInfo(),
    )

    console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())
    this.addAccount(accountContractManager.address, obsidionAccount)

    return obsidionAccount
  }

  private getObsidionAccountPromise: Promise<ObsidionAccount> | null = null

  /**
   * Get an existing Obsidion account wallet.
   *
   * After nuke-lazy refactor:
   * - Uses provided salt (or queries should be done externally)
   * - Queries isInitialized to determine setup vs normal mode
   */
  public async getObsidionAccountWallet(
    secretKey: Fr,
    authenticator: ObsidionAuthenticatorInterface,
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccount> {
    if (this.getObsidionAccountPromise) {
      return await this.getObsidionAccountPromise
    }

    this.getObsidionAccountPromise = (async () => {
      try {
        console.log("Getting obsidion account wallet with params:", {
          secretKey: secretKey.toString(),
          authenticator: {
            type: authenticator.constructor.name,
          },
          options: options.completeAddress?.toString() ?? "undefined",
          register: options.register ?? false,
        })

        // For existing accounts, use the stored CompleteAddress to avoid re-deriving
        // the address from the current artifact (which may have changed)
        let accountContractManager: ObsidionAccountContractManager
        let compAddress: CompleteAddress

        // TODO: make this cleaner
        if (options.completeAddress) {
          // Existing account: use stored CompleteAddress (has correct address from original artifact)
          accountContractManager = await ObsidionAccountContractManager.createFromCompleteAddress(
            secretKey,
            options.completeAddress,
            options.register ?? false,
          )
          compAddress = options.completeAddress
        } else {
          // New account or no stored address: derive from current artifact
          accountContractManager = await ObsidionAccountContractManager.create(
            secretKey,
            options.register ?? false,
          )
          compAddress = await accountContractManager.getCompleteAddress()
        }

        console.log("accountContractManager address: ", accountContractManager.address.toString())

        // Default pubkeyIndex to 0 - caller should use switchAuthenticator() to query actual state
        // which will set the correct pubkeyIndex based on on-chain state
        authenticator.setPubkeyIndex(0n)

        const obsidionAccount = new ObsidionAccount(
          this,
          compAddress,
          accountContractManager,
          authenticator,
          await this.node.getNodeInfo(),
        )

        console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

        this.addAccount(accountContractManager.address, obsidionAccount)

        // wait 0.5 secs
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

    // Default to sponsored FPC if no payment type specified
    const paymentType = options?.fpcPaymentType ?? FPCPaymentType.SPONSOR_FPC
    const contractName = getFPCContractName(paymentType)
    const fpcAddress = await contractService.getContractAddress(contractName)

    if (!fpcAddress) {
      throw new Error(`FPC address not found for payment type: ${paymentType}`)
    }

    let paymentMethod: FeePaymentMethod

    // For sponsored FPC, use ObsidionFeeJuicePaymentMethod
    // This means ObsidionWallet doesn't accept Aztec's SponsoredFPC.
    if (paymentType === FPCPaymentType.SPONSOR_FPC) {
      paymentMethod = new ObsidionFeeJuicePaymentMethod(fpcAddress, gas)
    } else {
      // For other FPCs (USDC, EURC), use visibility-based payment method
      const visibility = options?.visibility ?? Visibility.PUBLIC
      if (visibility === Visibility.PRIVATE) {
        paymentMethod = new PrivateFeePaymentMethod(fpcAddress, from, this, gas)
      } else {
        paymentMethod = new PublicFeePaymentMethod(fpcAddress, from, this, gas)
      }
    }

    return {
      from,
      fee: {
        paymentMethod,
      },
    }
  }

  /**
   * Get default gas settings
   * Helper for creating fee payment methods
   *
   * @returns Gas settings with current base fees * FEE_MULTIPLIER.
   */
  // TODO: probs best to not have the cranked multiplier
  protected async getGasSettings(): Promise<GasSettings> {
    return GasSettings.fallback({
      maxFeesPerGas: (await this.node.getCurrentMinFees()).mul(FEE_MULTIPLIER),
    })
  }

  /**
   * Get an account from the wallet's internal registry by address.
   * Required by BaseWallet abstract class.
   */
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

  public async getDeployPayloadPromise(secretKey: Fr): Promise<ExecutionPayload | undefined> {
    console.log("getDeployPayloadPromise")
    const accountContractManager = await ObsidionAccountContractManager.create(secretKey)
    const instance = await accountContractManager.getContractInstance()
    const contractClassFromNode = await this.node.getContractClass(instance.currentContractClassId)

    const payloads: ExecutionPayload[] = []

    /// In testnet where l1 chain id is 11155111, class has already been registered so we can skip this.
    if (contractClassFromNode === undefined) {
      const artifact = await accountContractManager.getContractArtifact()
      const classRegister = await publishContractClass(this, artifact)
      payloads.push(await classRegister.request())
    }

    if (payloads.length > 0) {
      return mergeExecutionPayloads(payloads)
    }

    return undefined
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

  /**
   * Simulate a single public call and return the result in the requested format.
   * @param call - The function call to simulate
   * @param returnType - The expected return type: 'fr' (default), 'bool', 'address', or 'bigint'
   */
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

  // /**
  //  * Creates fake account data for simulation purposes.
  //  * Uses stub accounts to simulate transactions without requiring actual account keys.
  //  */
  // private async getFakeAccountDataFor(address: AztecAddress) {
  //   const originalAccount = await this.getAccountFromAddress(address)
  //   const originalAddress = originalAccount.getCompleteAddress()
  //   const contractInstance = await this.pxe.getContractInstance(originalAddress.address)
  //   if (!contractInstance) {
  //     throw new Error(`No contract instance found for address: ${originalAddress.address}`)
  //   }
  //   const stubAccount = createStubAccount(originalAddress)
  //   const StubAccountContractArtifact = await getStubAccountContractArtifact()
  //   const instance = await getContractInstanceFromInstantiationParams(StubAccountContractArtifact, {
  //     salt: Fr.random(),
  //   })
  //   return { account: stubAccount, instance, artifact: StubAccountContractArtifact }
  // }

  /**
   * Simulates a transaction using stub accounts for production-ready behavior.
   * Always uses stub accounts to ensure consistent simulation without exposing keys.
   */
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
      feePaymentMethodOptions: feeOptions.accountFeePaymentMethodOptions,
    }

    const finalPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload

    // Use REAL account to create the tx request (with correct auth witnesses)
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
