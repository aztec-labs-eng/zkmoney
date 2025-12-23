import { TestWallet } from "@aztec/test-wallet/server"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  ObsidionAuthenticatorService,
} from "../services/index.js"
import { assert } from "ts-essentials"
import { GasSettings } from "@aztec/stdlib/gas"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { FEE_MULTIPLIER } from "../utils/constants.js"
import { AUTH_TYPE } from "../utils/types.js"
import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
import { createPXE as createPXEServer } from "@aztec/pxe/server"
import {
  ObsidionAccountInterface,
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
  ValidationMode,
} from "../obsidion/index.js"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/foundation/fields"
import { AccountManager, Aliased } from "@aztec/aztec.js/wallet"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DeployMethod, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { FunctionCall } from "@aztec/stdlib/abi"
import { createTxFromPublicCalls } from "../utils/index.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import type { RecoveryType } from "./recovery/types.js"

export type CreateObsidionAccountWalletOptions = {
  salt?: Salt
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

/**
 * ObsidionWallet is a wallet that can be used to interact with the Obsidion protocol.
 * TEMP: It extends the TestWallet class (FOR NOW) from the aztec-test-wallet package.
 * It acts as a wrapper to the PXE and AztecNode.
 * It also serves as account factory and manager.
 * It also serves as autehtnicator service registry,
 */
export class ObsidionWallet extends TestWallet {
  // Service registry for authenticator services
  private authenticatorServices: Map<AUTH_TYPE, ObsidionAuthenticatorService> = new Map()
  // Service registry for recovery module services (opt-in)
  private recoveryServices: Map<RecoveryType, unknown> = new Map()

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
  public registerRecoveryService(type: RecoveryType, service: unknown): void {
    this.recoveryServices.set(type, service)
  }

  public getRecoveryService<T>(type: RecoveryType): T | undefined {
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
    // Check for React Native or browser environments first, since process can be polyfilled
    // TODO: this is ugly, need to find a better way to detect the environment
    const isReactNative = typeof navigator !== "undefined" && navigator.product === "ReactNative"
    const isBrowser = typeof window !== "undefined" && !isReactNative
    const isNodeJS = !isReactNative && !isBrowser

    const pxe = isNodeJS
      ? await createPXEServer(node, pxeConfig, options)
      : await createPXELazy(node, pxeConfig, options)
    return new ObsidionWallet(pxe, node)
  }

  static async createWithPXE(pxe: PXE, node: AztecNode): Promise<ObsidionWallet> {
    return new ObsidionWallet(pxe, node)
  }

  // TODO: this is a temporary
  // Needed to add non-obsidion accounts to the wallet, e.g. obsiidon deployer fpc
  // having separate wallets for diff types of accounts didnt work somehow.
  // This will be gone after we move obsidiion deploye rfpc to server.
  async setAccounts(accounts: BaseAccount[]) {
    for (const account of accounts) {
      this.accounts.set(account.getAddress().toString(), account)
    }
  }

  // Todo: add create account methods
  async createObsidionAccount(
    secretKey: Fr,
    authenticator: ObsidionAuthenticatorInterface,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    const { updateStatus } = options ?? {}
    updateStatus?.(`Crafting account...`)
    const SALT = options?.salt ?? (await authenticator.getSalt())

    console.log("Creating obsidion account with params:", {
      secretKey: secretKey.toString(),
      authenticator: {
        type: authenticator.constructor.name,
      },
      salt: SALT?.toString(),
    })

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(authenticator)

    const accountManager = await AccountManager.create(
      this,
      secretKey,
      obsidionAccountContractClass,
      SALT,
    )

    console.log("accountManager address: ", accountManager.address.toString())

    // Create initial validation mode in lazy mode since we're creating with the original authenticator
    const classId = (await obsidionAccountContractClass.getContractClassId(secretKey))
      .originalClassId
    authenticator.setValidationMode(ValidationMode.lazy(classId))

    // Instantiate ObsidionAccountWalletWithKey
    const obsidionAccount = new ObsidionAccountWithSecretKey(
      this,
      new ObsidionAccountInterface(
        authenticator,
        await accountManager.getCompleteAddress(),
        await this.aztecNode.getNodeInfo(),
      ),
      secretKey,
      await obsidionAccountContractClass.getContractArtifact(),
      SALT,
    )

    await this.registerContract(
      accountManager.getInstance(),
      await obsidionAccountContractClass.getContractArtifact(),
      secretKey,
    )

    console.log("accountManager address: ", accountManager.address.toString())
    console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())
    this.accounts.set(accountManager.address.toString(), obsidionAccount)

    return obsidionAccount
  }

  public async getObsidionAccountWallet(
    secretKey: Fr,
    authenticator: ObsidionAuthenticatorInterface,
    salt: Salt, // now this is init arg hash but still called salt
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWithSecretKey> {
    console.log("Getting obsidion account wallet with params:", {
      secretKey: secretKey.toString(),
      authenticator: {
        type: authenticator.constructor.name,
      },
      salt: salt.toString(),
      options: options,
    })

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authenticator,
      options.register ? secretKey : undefined,
    )

    const accountManager = await AccountManager.create(
      this,
      secretKey,
      obsidionAccountContractClass,
      salt,
    )

    console.log("accountManager address: ", accountManager.address.toString())

    const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    console.log("compAddress: ", compAddress.toString())
    console.log("aztec address from compAddress: ", compAddress.address.toString())

    // Create initial validation mode in lazy mode since we're assuming original authenticator
    // If a different authenticator is being used, call switchAuthenticator() on the returned account
    const classId = (await obsidionAccountContractClass.getContractClassId(secretKey))
      .originalClassId
    authenticator.setValidationMode(ValidationMode.lazy(classId))

    const obsidionAccount = new ObsidionAccountWithSecretKey(
      this,
      new ObsidionAccountInterface(authenticator, compAddress, await this.aztecNode.getNodeInfo()),
      secretKey,
      await obsidionAccountContractClass.getContractArtifact(),
      salt,
    )

    console.log("accountManager address: ", accountManager.address.toString())
    console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())

    this.accounts.set(accountManager.address.toString(), obsidionAccount)
    return obsidionAccount
  }

  async getDefaultPaymentOptions(
    from: AztecAddress,
    IsSentByObsidionDeployer: boolean,
  ): Promise<SendInteractionOptions> {
    const contractServiceInstance = ContractService.getInstance()
    const fpcAddress = await contractServiceInstance.getContractAddress(
      DEFAULT_CONTRACTS.obsidionDeployerFPC,
    )
    assert(fpcAddress, "FPC address not found")

    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await this.node.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
    })
    // if the tx is sent by the obsidion deployer, e.g. deployment, use the fee juice payment method
    // otherwise, use the obsidion fee juice payment method
    const paymentMethod = !IsSentByObsidionDeployer
      ? new ObsidionFeeJuicePaymentMethod(fpcAddress, gasSettings)
      : undefined

    from = IsSentByObsidionDeployer ? fpcAddress : from

    const options: SendInteractionOptions = {
      from,
      fee: { paymentMethod, gasSettings },
    }

    return options
  }

  public async getAccountFromAddress(address: AztecAddress): Promise<BaseAccount> {
    const account = this.accounts.get(address.toString())
    assert(account, "Account not found for address")
    return account as BaseAccount
  }

  public async getAccounts(): Promise<Aliased<AztecAddress>[]> {
    return Array.from(this.accounts.values()).map((account) => ({
      alias: account.getAddress().toString(),
      item: account.getAddress(),
    }))
  }

  public async getDeployPayloadPromise(
    secretKey: Fr,
    salt: Salt,
    accContractClass: ObsidionAccountContractClass,
  ): Promise<ExecutionPayload | undefined> {
    console.log("getDeployPayloadPromise")
    const artifact = await accContractClass.getContractArtifact()
    const contractInstance = await accContractClass.getContractInstance(secretKey)
    const deployMethod = new DeployMethod(contractInstance.publicKeys, this, artifact, (address) =>
      ObsidionAccountContract.at(address, artifact, this),
    )

    const contractInstanceFromNode = await this.node.getContract(contractInstance.address)
    const contractClassFromNode = await this.node.getContractClass(
      contractInstance.currentContractClassId,
    )

    const instance = await deployMethod.getInstance({
      skipInitialization: true,
      skipInstancePublication: contractInstanceFromNode !== undefined,
      // class already published -> skip class publication and vice versa
      skipClassPublication: contractClassFromNode !== undefined,
      contractAddressSalt: new Fr(salt),
    })

    const payloads: ExecutionPayload[] = []

    /// In testnet where l1 chain id is 11155111, class has already been registered so we can skip this.
    if (contractClassFromNode === undefined) {
      const classRegister = await publishContractClass(this, artifact)
      payloads.push(await classRegister.request())
    }

    if (contractInstanceFromNode === undefined) {
      const instanceRegister = await publishInstance(this, instance)
      payloads.push(await instanceRegister.request())
    }

    console.log(
      "calls: ",
      payloads.map((payload) => payload.calls.map((c) => c.name.toString())),
    )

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

  private _nodeInfo = lazyValue(async () => {
    const info = await this.aztecNode.getNodeInfo()
    const blockHeader = (await this.aztecNode.getBlockHeader())!
    return { info, blockHeader }
  })
}
