import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  CompleteAddress,
  AztecNode,
  DeployMethod,
  publishInstance,
  publishContractClass,
} from "@aztec/aztec.js"
import { type Salt } from "@aztec/aztec.js/account"
import { ExecutionPayload, mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { computeContractAddressFromInstance } from "@aztec/stdlib/contract"
import {
  ObsidionAccountContractClass,
  ObsidionAccountWalletWithKey,
  ObsidionAccount,
  ObsidionAuthenticatorInterface,
} from "../obsidion/index.js"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"

type CreateObsidionAccountWalletOptions = {
  salt?: Fr
  timeout?: number
  updateStatus?: (status: string) => void
}

type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
}
/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param fpcAddress - Obsidian FPC address paying for the fees.
 * @param salt - Deployment salt. optional.
 */

export class ObsidionAccountService {
  private pxe: PXE
  private aztecNode: AztecNode

  constructor(pxe: PXE, aztecNode: AztecNode) {
    this.pxe = pxe
    this.aztecNode = aztecNode
  }

  public async createObsidionAccountWallet(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    options?: CreateObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWalletWithKey> {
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

    console.log("About to call AccountManager.create...")
    console.log("Parameters:", {
      secretKey: secretKey.toString(),
      SALT: SALT?.toString(),
      contractClass: typeof obsidionAccountContractClass,
    })

    let accountManager
    try {
      accountManager = await AccountManager.create(
        this.pxe,
        secretKey,
        obsidionAccountContractClass,
        SALT,
      )
      console.log("AccountManager.create succeeded!")
      console.log("accountManager address: ", accountManager.getAddress().toString())
    } catch (accountManagerError) {
      console.error("AccountManager.create failed:", accountManagerError)
      console.error("Error details:", {
        message:
          accountManagerError instanceof Error ? accountManagerError.message : "Unknown error",
        stack: accountManagerError instanceof Error ? accountManagerError.stack : "No stack",
      })
      throw accountManagerError
    }

    // Note: wonder if this registration is needed here when registerAccount is done in getDeployPayloadPromise
    // If registerContract is also done under the hood, we can remove this
    await accountManager.register()

    // Instanciate ObsidionAccountWalletWithKey
    const obsidionAccount = new ObsidionAccountWalletWithKey(
      this.pxe,
      new ObsidionAccount(
        authWitnessProvider,
        await accountManager.getCompleteAddress(),
        await this.pxe.getNodeInfo(),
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

    return obsidionAccount
  }

  public async getObsidionAccountWallet(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    salt: Salt, // now this is init arg hash but still called salt
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWalletWithKey> {
    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
      options.register ? secretKey : undefined,
    )

    const accountManager = await AccountManager.create(
      this.pxe,
      secretKey,
      obsidionAccountContractClass,
      salt,
    )

    const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    const isInitialPubkeys = await authWitnessProvider.getIsInitialPubkeys(this.aztecNode, [
      accountManager.getAddress().toField(),
    ])

    return new ObsidionAccountWalletWithKey(
      this.pxe,
      new ObsidionAccount(authWitnessProvider, compAddress, await this.pxe.getNodeInfo(), {
        // if the contract is publicly deployed, we don't need to deploy it again
        deployPayloadPromise: (await this.pxe.getContractMetadata(accountManager.getAddress()))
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

  private async getDeployPayloadPromise(
    accountManager: AccountManager,
    accContractClass: ObsidionAccountContractClass,
  ): Promise<ExecutionPayload> {
    const artifact = await accContractClass.getContractArtifact()
    const wallet = await accountManager.getWallet()
    const deployMethod = new DeployMethod(
      accountManager.getInstance().publicKeys,
      wallet,
      artifact,
      (address) => ObsidionAccountContract.at(address, artifact, wallet),
    )

    const instance = await deployMethod.getInstance({
      skipInitialization: true,
      skipInstancePublication: false,
      // class already published -> skip class publication and vice versa
      // skipClassPublication: isContractClassPubliclyRegistered,
      universalDeploy: true,
      contractAddressSalt: new Fr(accountManager.salt),
    })

    const calls: ExecutionPayload[] = []

    /// In testnet where l1 chain id is 11155111, class has already been registered so we can skip this.
    if ((await this.aztecNode.getChainId()) === 31337) {
      const classRegister = await publishContractClass(wallet, artifact)
      calls.push(await classRegister.request())
    }

    const publicDeploy = await publishInstance(wallet, instance)
    calls.push(await publicDeploy.request())

    return mergeExecutionPayloads(calls)
  }

  /**
   * Precomputes the account address for a given secret key and salt.
   * @param pxe - An PXE server instance.
   * @param secretKey - Secret key used to derive all the keystore keys.
   * @param authWitnessProvider - Auth witness provider instance.
   * @param salt - Deployment salt.
   */
  public async precomputeAccountAddress(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
  ): Promise<AztecAddress> {
    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
    )

    const contractInstance = await obsidionAccountContractClass.getContractInstance(secretKey)

    return computeContractAddressFromInstance(contractInstance)
  }
}
