import { BaseWallet } from "@aztec/wallet-sdk/base-wallet"
import { ObsidionAuthenticatorService, ContractService, DEFAULT_CONTRACTS, FPCPaymentType } from "../services/index.js"
import { publishContractClass } from "@aztec/aztec.js/deployment"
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
import { Account, BaseAccount, SignerlessAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SendInteractionOptions, SimulateInteractionOptions } from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { FunctionCall } from "@aztec/stdlib/abi"
import { createTxFromPublicCalls, isNodeJS } from "../utils/index.js"
import { getStubAccountContractArtifact, createStubAccount } from "@aztec/accounts/stub/lazy"
import { getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import type { DefaultAccountEntrypointOptions } from "@aztec/entrypoints/account"
import { AUTH_TYPE } from "../utils/types.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeePaymentMethod, PrivateFeePaymentMethod, PublicFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ObsidionFeeJuicePaymentMethod } from "../feePaymentMethod/index.js"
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

  async getDefaultSendOptions(from: AztecAddress): Promise<SendInteractionOptions> {
    return this.createSponsoredFeePaymentMethod(from)
  }

  /**
   * Get default gas settings
   * Helper for creating fee payment methods
   *
   * @returns Gas settings with current base fees * 1.5.
   */
  async getGasSettings(): Promise<GasSettings> {
    return GasSettings.default({
      maxFeesPerGas: (await this.node.getCurrentBaseFees()).mul(1.5),
    })
  }

  /**
   * Create a sponsored fee payment method using the Sponsored FPC
   * This FPC pays fees in fee juice without requiring user payment
   *
   * @returns Sponsored fee payment method
   */
  async createSponsoredFeePaymentMethod(sender: AztecAddress): Promise<SendInteractionOptions> {
    const contractService = ContractService.getInstance()
    const fpcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    if (!fpcAddress) {
      throw new Error("Sponsored FPC address not found")
    }
    return {
      from: sender,
      fee: {
        paymentMethod: new ObsidionFeeJuicePaymentMethod(fpcAddress, await this.getGasSettings()),
      },
    }
  }

  /**
   * Create a fee payment method for a specific FPC payment type
   * Automatically selects private or public payment based on visibility
   *
   * @param visibility - Private or public fee payment
   * @param fpcPaymentType - FPC payment type (USDC, EURC, etc.)
   * @param sender - Address paying the fee
   * @param gasSettings - Optional custom gas settings
   * @returns Send interaction options with fee payment method configured
   */
  // NOTE: this is not used for now as we keep using our own sponsored fpc contract
  async createFeePaymentMethod(
    visibility: Visibility,
    fpcPaymentType: FPCPaymentType,
    sender: AztecAddress,
    gasSettings?: GasSettings,
  ): Promise<SendInteractionOptions> {
    const contractService = ContractService.getInstance()
    const fpcAddress = await contractService.getFPCContractAddress(fpcPaymentType)
    if (!fpcAddress) {
      throw new Error(`FPC address not found for payment type: ${fpcPaymentType}`)
    }

    const gas = gasSettings || (await this.getGasSettings())

    let paymentMethod: FeePaymentMethod
    if (visibility === Visibility.PRIVATE) {
      paymentMethod = new PrivateFeePaymentMethod(fpcAddress, sender, this, gas)
    } else {
      paymentMethod = new PublicFeePaymentMethod(fpcAddress, sender, this, gas)
    }

    return {
      from: sender,
      fee: {
        paymentMethod,
      },
    }
  }

  /**
   * Get an account from the wallet's internal registry by address.
   * Required by BaseWallet abstract class.
   */
  public async getAccountFromAddress(address: AztecAddress): Promise<Account> {
    let account: Account | undefined;
    if (address.equals(AztecAddress.ZERO)) {
      const chainInfo = await this.getChainInfo();
      account = new SignerlessAccount(chainInfo);
    } else {
      account = this.accounts.get(address?.toString() ?? '');
    }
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

    // Wait for world state to be synced to the latest block
    const chainTip = await this.node.getBlockNumber()
    let syncStatus = await this.node.getWorldStateSyncStatus()

    let retries = 0
    while (syncStatus.latestBlockNumber < chainTip && retries < 20) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      syncStatus = await this.node.getWorldStateSyncStatus()
      retries++
    }

    const tx = await createTxFromPublicCalls(await this._getNodeInfo(), calls)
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
  async simulatePublicCall(call: FunctionCall, returnType: 'fr'): Promise<Fr | undefined>
  async simulatePublicCall(call: FunctionCall, returnType: 'bool'): Promise<boolean>
  async simulatePublicCall(call: FunctionCall, returnType: 'address'): Promise<AztecAddress>
  async simulatePublicCall(call: FunctionCall, returnType: 'bigint'): Promise<bigint>
  async simulatePublicCall(
    call: FunctionCall,
    returnType?: 'fr' | 'bool' | 'address' | 'bigint',
  ): Promise<Fr | undefined | boolean | AztecAddress | bigint> {
    const result = await this.simulatePublicCalls([call])
    const value = result[0]?.[0]

    switch (returnType) {
      case 'bool':
        return value?.toBigInt() !== 0n
      case 'address':
        if (!value) throw new Error('Failed to get address from public call')
        return AztecAddress.fromField(value)
      case 'bigint':
        return value?.toBigInt() ?? 0n
      case 'fr':
      default:
        return value
    }
  }

  /**
   * Creates fake account data for simulation purposes.
   * Uses stub accounts to simulate transactions without requiring actual account keys.
   */
  private async getFakeAccountDataFor(address: AztecAddress) {
    const chainInfo = await this.getChainInfo()

    const originalAccount = await this.getAccountFromAddress(address)
    const originalAddress = originalAccount.getCompleteAddress()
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

  private async _getNodeInfo() {
    const info = await this.node.getNodeInfo()
    const blockHeader = (await this.node.getBlockHeader())!
    return { info, blockHeader }
  }
}
