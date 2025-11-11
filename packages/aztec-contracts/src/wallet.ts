import { TestWallet } from "@aztec/test-wallet/server"
import { ContractService, DEFAULT_CONTRACTS } from "./services/index.js"
import { assert } from "ts-essentials"
import { GasSettings } from "@aztec/stdlib/gas"
import { publishContractClass, publishInstance } from "@aztec/aztec.js/deployment"
import { FEE_MULTIPLIER } from "./utils/constants.js"
// import { ObsidionFeeJuicePaymentMethod } from "./fee/obsidion_feepayment_method.js"
import { createPXE, getPXEConfig, PXE, PXEConfig, PXECreationOptions } from "@aztec/pxe/server"
import {
  CreateObsidionAccountWalletOptions,
  GetObsidionAccountWalletOptions,
} from "./services/ObsidionAccountService.js"
import {
  ObsidionAccount,
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
} from "./obsidion/index.js"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { ObsidionAccountContract } from "./artifacts/ObsidionAccount.js"
import { computePartialAddress } from "@aztec/stdlib/contract"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/foundation/fields"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { Salt } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { DeployMethod, SendInteractionOptions } from "@aztec/aztec.js/contracts"

export class AztecWallet extends TestWallet {
  constructor(public pxe: PXE, public node: AztecNode) {
    super(pxe, node)
  }

  static async create(
    node: AztecNode,
    overridePXEConfig?: Partial<PXEConfig>,
    options: PXECreationOptions = { loggers: {} },
  ): Promise<AztecWallet> {
    const pxeConfig = Object.assign(getPXEConfig(), {
      proverEnabled: overridePXEConfig?.proverEnabled ?? false,
      ...overridePXEConfig,
    })
    const pxe = await createPXE(node, pxeConfig, options)
    return new AztecWallet(pxe, node)
  }

  static async createWithPXE(pxe: PXE, node: AztecNode): Promise<AztecWallet> {
    return new AztecWallet(pxe, node)
  }

  // Todo: add create account methods

  async createObsidionAccount(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    options?: CreateObsidionAccountWalletOptions,
  ) {
    // const obsidionAccount = await this.obsidionAccountService.createObsidionAccountWallet(
    //   secretKey,
    //   authWitnessProvider,
    //   options,
    // )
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

    await this.pxe.registerAccount(
      secretKey,
      await computePartialAddress(accountManager.getInstance()),
    )
    await this.registerContract({
      instance: accountManager.getInstance(),
      artifact: await obsidionAccountContractClass.getContractArtifact(),
    })

    this.accounts.set(accountManager.address.toString(), obsidionAccount)

    return obsidionAccount
  }

  public async getObsidionAccountWallet(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    salt: Salt, // now this is init arg hash but still called salt
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWithSecretKey> {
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

    const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    const isInitialPubkeys = await authWitnessProvider.getIsInitialPubkeys(this.aztecNode, [
      accountManager.address.toField(),
    ])

    return new ObsidionAccountWithSecretKey(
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
  }

  async getDefaultPaymentOptions(from: AztecAddress, IsSentByObsidionDeployer: boolean) {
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
    // const paymentMethod = !IsSentByObsidionDeployer
    //   ? new ObsidionFeeJuicePaymentMethod(fpcAddress, gasSettings)
    //   : undefined
    const paymentMethod = undefined

    const options: SendInteractionOptions = {
      from: IsSentByObsidionDeployer ? fpcAddress : from,
      fee: { paymentMethod, gasSettings },
    }
    return options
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
