import { ProvenTx, TestWallet } from "@aztec/test-wallet/server"
import { ContractService, DEFAULT_CONTRACTS } from "../services/index.js"
import { assert } from "ts-essentials"
import { GasSettings } from "@aztec/stdlib/gas"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { FEE_MULTIPLIER } from "../utils/constants.js"
import { ObsidionFeeJuicePaymentMethod } from "../fee/obsidion_feepayment_method.js"
import { getPXEConfig, type PXEConfig } from "@aztec/pxe/config"
import { createPXE as createPXELazy, PXE, PXECreationOptions } from "@aztec/pxe/client/lazy"
import { createPXE as createPXEServer } from "@aztec/pxe/server"
import {
  ObsidionAccount,
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
} from "../obsidion/index.js"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/foundation/fields"
import { AccountManager, Aliased, SendOptions, UserFeeOptions } from "@aztec/aztec.js/wallet"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DeployMethod, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { CompleteAddress } from "@aztec/aztec.js/addresses"
import { TxExecutionRequest, TxProvingResult } from "@aztec/stdlib/tx"

export type CreateObsidionAccountWalletOptions = {
  salt?: Fr
  timeout?: number
  updateStatus?: (status: string) => void
}

export type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}

export class ObsidionWallet extends TestWallet {
  constructor(public pxe: PXE, public node: AztecNode) {
    super(pxe, node)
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
  async setAccounts(accounts: BaseAccount[]) {
    for (const account of accounts) {
      this.accounts.set(account.getAddress().toString(), account)
    }
  }

  // Todo: add create account methods

  async createObsidionAccount(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    const { updateStatus } = options ?? {}
    updateStatus?.(`Crafting account...`)
    const SALT = options?.salt ?? (await authWitnessProvider.getSalt())

    console.log("Creating obsidion account with params:", {
      secretKey: secretKey.toString(),
      authWitnessProvider: {
        type: authWitnessProvider.constructor.name,
      },
      salt: SALT?.toString(),
    })

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
    )

    const accountManager = await AccountManager.create(
      this,
      secretKey,
      obsidionAccountContractClass,
      SALT,
    )

    console.log("accountManager address: ", accountManager.address.toString())

    // Instanciate ObsidionAccountWalletWithKey
    const obsidionAccount = new ObsidionAccountWithSecretKey(
      this,
      new ObsidionAccount(
        authWitnessProvider,
        await accountManager.getCompleteAddress(),
        await this.aztecNode.getNodeInfo(),
        {
          deployPayloadPromise: this.getDeployPayloadPromise(
            accountManager,
            obsidionAccountContractClass,
          ),
          accountClassId: accountManager.getInstance().currentContractClassId,
        },
      ),
      secretKey,
      this.aztecNode,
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
    authWitnessProvider: ObsidionAuthenticatorInterface,
    salt: Salt, // now this is init arg hash but still called salt
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWithSecretKey> {
    console.log("Getting obsidion account wallet with params:", {
      secretKey: secretKey.toString(),
      authWitnessProvider: {
        type: authWitnessProvider.constructor.name,
      },
      salt: salt.toString(),
      options: options,
    })

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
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

    const isInitialPubkeys = await authWitnessProvider.getIsInitialPubkeys(this.aztecNode, [
      accountManager.address.toField(),
    ])

    const obsidionAccount = new ObsidionAccountWithSecretKey(
      this,
      new ObsidionAccount(authWitnessProvider, compAddress, await this.aztecNode.getNodeInfo(), {
        // if the contract is publicly deployed, we don't need to deploy it again
        deployPayloadPromise: (await this.pxe.getContractMetadata(accountManager.address))
          .isContractPublished
          ? undefined
          : this.getDeployPayloadPromise(accountManager, obsidionAccountContractClass),

        /// TODO: isInitialPubkeys === true -> pass accountClassId
        accountClassId: isInitialPubkeys
          ? accountManager.getInstance().currentContractClassId
          : undefined,
      }),
      secretKey,
      this.aztecNode,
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

  private async getDeployPayloadPromise(
    accountManager: AccountManager,
    accContractClass: ObsidionAccountContractClass,
  ): Promise<ExecutionPayload> {
    const artifact = await accContractClass.getContractArtifact()
    const deployMethod = new DeployMethod(
      accountManager.getInstance().publicKeys,
      this,
      artifact,
      (address) => ObsidionAccountContract.at(address, artifact, this),
    )

    const contractClassMetadata = await this.pxe.getContractClassMetadata(
      accountManager.getInstance().currentContractClassId,
    )

    const instance = await deployMethod.getInstance({
      skipInitialization: true,
      skipInstancePublication: false,
      // class already published -> skip class publication and vice versa
      skipClassPublication: contractClassMetadata.isContractClassPubliclyRegistered,
      contractAddressSalt: new Fr(accountManager.salt),
    })

    const calls: ExecutionPayload[] = []

    /// In testnet where l1 chain id is 11155111, class has already been registered so we can skip this.
    if ((await this.aztecNode.getChainId()) === 31337) {
      const classRegister = await publishContractClass(this, artifact)
      calls.push(await classRegister.request())
    }

    const publicDeploy = await publishInstance(this, instance)
    calls.push(await publicDeploy.request())

    return mergeExecutionPayloads(calls)
  }
}
