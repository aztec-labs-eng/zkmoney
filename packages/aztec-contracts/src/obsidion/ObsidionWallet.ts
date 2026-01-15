import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import { assert } from "ts-essentials"
import { GasSettings } from "@aztec/stdlib/gas"
import { publishContractClass } from "@aztec/aztec.js/deployment"
import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
import { createPXE as createPXEServer } from "@aztec/pxe/server"
import { ObsidionAccount } from "./ObsidionAccount.js"
import { ObsidionAuthenticatorInterface } from "./authenticators/index.js"
import { ObsidionAccountContractManager } from "./ObsidionAccountContractManager.js"
import { ExecutionPayload, mergeExecutionPayloads, TxSimulationResult } from "@aztec/stdlib/tx"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { Aliased } from "@aztec/aztec.js/wallet"
import { Account, BaseAccount, Salt } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SendInteractionOptions, SimulateInteractionOptions } from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { FunctionCall } from "@aztec/stdlib/abi"
import { createTxFromPublicCalls, isNodeJS } from "../utils/index.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { getStubAccountContractArtifact, createStubAccount } from "@aztec/accounts/stub/lazy"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import type { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ObsidionAuthenticatorService,
} from "../services/index.js"
import { FEE_MULTIPLIER } from "../utils/constants.js"
import { AUTH_TYPE } from "../utils/types.js"

export type CreateObsidionAccountWalletOptions = {
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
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
  private accounts: Map<string, Account> = new Map()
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

    const pxe = isNodeJS()
      ? await createPXEServer(node, pxeConfig, options)
      : await createPXELazy(node, pxeConfig, options)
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

  // TODO: this is a temporary
  // Needed to add non-obsidion accounts to the wallet, e.g. obsiidon deployer fpc
  // having separate wallets for diff types of accounts didnt work somehow.
  // This will be gone after we move obsidiion deployer fpc to server.
  async setAccounts(accounts: BaseAccount[]) {
    for (const account of accounts) {
      this.accounts.set(account.getAddress().toString(), account)
    }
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
      await this.aztecNode.getNodeInfo(),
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
          await this.aztecNode.getNodeInfo(),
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

  async getDefaultPaymentOptions(
    from: AztecAddress,
    IsSentByObsidionDeployer: boolean,
  ): Promise<SendInteractionOptions> {
    console.log("[getDefaultPaymentOptions] ═══════════════════════════════════════════")
    console.log("[getDefaultPaymentOptions] from:", from.toString())
    console.log("[getDefaultPaymentOptions] IsSentByObsidionDeployer:", IsSentByObsidionDeployer)

    const contractServiceInstance = ContractService.getInstance()
    const fpcAddress = await contractServiceInstance.getContractAddress(
      DEFAULT_CONTRACTS.obsidionDeployerFPC,
    )
    console.log("[getDefaultPaymentOptions] fpcAddress:", fpcAddress?.toString() ?? "undefined")
    assert(fpcAddress, "FPC address not found")

    console.log("[getDefaultPaymentOptions] Getting current base fees from node...")
    const baseFees = await this.node.getCurrentBaseFees()
    console.log("[getDefaultPaymentOptions] baseFees:", baseFees?.toString?.() ?? "NO_TOSTRING")
    console.log("[getDefaultPaymentOptions] baseFees type:", typeof baseFees)
    console.log(
      "[getDefaultPaymentOptions] baseFees.feePerDaGas:",
      baseFees?.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] baseFees.feePerDaGas type:",
      typeof baseFees?.feePerDaGas,
    )
    console.log(
      "[getDefaultPaymentOptions] baseFees.feePerL2Gas:",
      baseFees?.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] baseFees.feePerL2Gas type:",
      typeof baseFees?.feePerL2Gas,
    )

    console.log("[getDefaultPaymentOptions] Multiplying by FEE_MULTIPLIER:", FEE_MULTIPLIER)
    const multipliedFees = baseFees.mul(FEE_MULTIPLIER)
    console.log(
      "[getDefaultPaymentOptions] multipliedFees:",
      multipliedFees?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] multipliedFees.feePerDaGas:",
      multipliedFees?.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] multipliedFees.feePerDaGas type:",
      typeof multipliedFees?.feePerDaGas,
    )
    console.log(
      "[getDefaultPaymentOptions] multipliedFees.feePerL2Gas:",
      multipliedFees?.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] multipliedFees.feePerL2Gas type:",
      typeof multipliedFees?.feePerL2Gas,
    )

    console.log("[getDefaultPaymentOptions] Creating GasSettings.default...")
    const gasSettings = GasSettings.default({
      maxFeesPerGas: multipliedFees,
    })
    console.log("[getDefaultPaymentOptions] gasSettings created")
    console.log(
      "[getDefaultPaymentOptions] gasSettings.maxFeesPerGas:",
      gasSettings.maxFeesPerGas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] gasSettings.maxFeesPerGas.feePerDaGas:",
      gasSettings.maxFeesPerGas?.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] gasSettings.maxFeesPerGas.feePerDaGas type:",
      typeof gasSettings.maxFeesPerGas?.feePerDaGas,
    )
    console.log(
      "[getDefaultPaymentOptions] gasSettings.maxFeesPerGas.feePerL2Gas:",
      gasSettings.maxFeesPerGas?.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
    )
    console.log(
      "[getDefaultPaymentOptions] gasSettings.maxFeesPerGas.feePerL2Gas type:",
      typeof gasSettings.maxFeesPerGas?.feePerL2Gas,
    )

    // if the tx is sent by the obsidion deployer, e.g. deployment, use the fee juice payment method
    // otherwise, use the obsidion fee juice payment method
    console.log(
      "[getDefaultPaymentOptions] Creating paymentMethod, IsSentByObsidionDeployer:",
      IsSentByObsidionDeployer,
    )
    const paymentMethod = !IsSentByObsidionDeployer
      ? new ObsidionFeeJuicePaymentMethod(fpcAddress, gasSettings)
      : undefined
    console.log("[getDefaultPaymentOptions] paymentMethod created:", !!paymentMethod)

    from = IsSentByObsidionDeployer ? fpcAddress : from
    console.log("[getDefaultPaymentOptions] final from:", from.toString())

    const options: SendInteractionOptions = {
      from,
      fee: { paymentMethod, gasSettings },
    }

    console.log("[getDefaultPaymentOptions] Returning options")
    console.log("[getDefaultPaymentOptions] ═══════════════════════════════════════════")
    return options
  }

  /**
   * Get an account from the wallet's internal registry by address.
   * Required by BaseWallet abstract class.
   */
  protected async getAccountFromAddress(address: AztecAddress): Promise<Account> {
    const account = this.accounts.get(address.toString())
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
    // avoid unnecessary calls to node
    if (calls.length === 0) {
      return []
    }

    const tx = await createTxFromPublicCalls(await this._nodeInfo(), calls)
    const result = await this.aztecNode.simulatePublicCalls(tx)
    const returnValues = result.publicReturnValues.map((x) => x.values ?? [])
    return returnValues
  }

  /**
   * Creates fake account data for simulation purposes.
   * Uses stub accounts to simulate transactions without requiring actual account keys.
   */
  private async getFakeAccountDataFor(address: AztecAddress) {
    const chainInfo = await this.getChainInfo()
    const originalAccount = await this.getAccountFromAddress(address)
    const originalAddress = await originalAccount.getCompleteAddress()
    const { contractInstance } = await this.pxe.getContractMetadata(originalAddress.address)
    if (!contractInstance) {
      throw new Error(`No contract instance found for address: ${originalAddress.address}`)
    }
    const stubAccount = createStubAccount(originalAddress, chainInfo)
    const StubAccountContractArtifact = await getStubAccountContractArtifact()
    const instance = await getContractInstanceFromInstantiationParams(StubAccountContractArtifact, {
      salt: Fr.random(),
    })
    return { account: stubAccount, instance, artifact: StubAccountContractArtifact }
  }

  /**
   * Simulates a transaction using stub accounts for production-ready behavior.
   * Always uses stub accounts to ensure consistent simulation without exposing keys.
   */
  override async simulateTx(
    executionPayload: ExecutionPayload,
    opts: SimulateInteractionOptions,
  ): Promise<TxSimulationResult> {
    const feeOptions = opts.fee?.estimateGas
      ? await this.completeFeeOptionsForEstimation(
          opts.from,
          executionPayload.feePayer,
          opts.fee?.gasSettings,
        )
      : await this.completeFeeOptions(opts.from, executionPayload.feePayer, opts.fee?.gasSettings)
    const feeExecutionPayload = await feeOptions.walletFeePaymentMethod?.getExecutionPayload()
    const executionOptions: DefaultAccountEntrypointOptions = {
      txNonce: Fr.random(),
      cancellable: this.cancellableTransactions,
      feePaymentMethodOptions: feeOptions.accountFeePaymentMethodOptions,
    }
    const finalPayload = feeExecutionPayload
      ? mergeExecutionPayloads([feeExecutionPayload, executionPayload])
      : executionPayload
    const { account, instance, artifact } = await this.getFakeAccountDataFor(opts.from)
    const txRequest = await account.createTxExecutionRequest(
      finalPayload,
      feeOptions.gasSettings,
      executionOptions,
    )
    const contractOverrides = { [opts.from.toString()]: { instance, artifact } }
    return this.pxe.simulateTx(txRequest, true, true, true, { contracts: contractOverrides })
  }

  private _nodeInfo = lazyValue(async () => {
    const info = await this.aztecNode.getNodeInfo()
    const blockHeader = (await this.aztecNode.getBlockHeader())!
    return { info, blockHeader }
  })
}
