import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  CompleteAddress,
  AztecNode,
  FunctionCall,
  DeployMethod,
} from "@aztec/aztec.js"
import { FunctionSelector, FunctionType } from "@aztec/aztec.js/abi"
import { type Salt } from "@aztec/aztec.js/account"
import { ObsidionAccountContractClass } from "../obsidion4/ObsidionAccountContractClass.js"
import { ObsidionAccountWalletWithKey } from "../obsidion4/ObsidionAccountWalletWithKey.js"
import { ObsidionAccount } from "../obsidion4/ObsidionAccount.js"
import { ObsidionAuthenticatorInterface } from "../obsidion4/authenticators/index.js"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { createTxFromPublicCalls } from "../utils/index.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { ObsidionAuthWitnessProviderInterface } from "../obsidion4/ObsidionAccountContractClass.js"
import { ObsidionAccountContract } from "../artifacts/ObsidionAccount.js"

type CreateObsidionAccountWalletOptions = {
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

export class ObsidionAccountService4 {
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
    // const SALT = (await authWitnessProvider.getDeploymentFunctionAndArgs())?.constructorArgs[0]
    const SALT = await authWitnessProvider.getSalt()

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
      this.pxe,
      secretKey,
      obsidionAccountContractClass,
      SALT,
    )

    console.log("accountManager address: ", accountManager.getAddress().toString())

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
    // const precomputedAddress = await this.precomputeAccountAddress(
    //   this.pxe,
    //   secretKey,
    //   salt,
    //   authWitnessProvider,
    // )

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
      // precomputedAddress,
      // secretKey,
    )

    const accountManager = await AccountManager.create(
      this.pxe,
      secretKey,
      obsidionAccountContractClass,
      salt,
    )

    console.log("accountManager: ", accountManager.getAddress().toString())

    const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    if (options.register) {
      await accountManager.register()
    }

    const isInitialPubkeys = await authWitnessProvider.getIsInitialPubkeys(this.aztecNode, [
      accountManager.getAddress().toField(),
    ])

    console.log("isInitialPubkeys: ", isInitialPubkeys)

    return new ObsidionAccountWalletWithKey(
      this.pxe,
      new ObsidionAccount(authWitnessProvider, compAddress, await this.pxe.getNodeInfo(), {
        // if the contract is publicly deployed, we don't need to deploy it again
        deployPayloadPromise: (await this.pxe.getContractMetadata(accountManager.getAddress()))
          .isContractPubliclyDeployed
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

    return deployMethod.request({
      skipInitialization: true,
      skipPublicDeployment: false,
      skipClassRegistration: false,
      universalDeploy: true,
      contractAddressSalt: new Fr(accountManager.salt),
    })
  }

  /**
   * Precomputes the account address for a given secret key and salt.
   * @param pxe - An PXE server instance.
   * @param secretKey - Secret key used to derive all the keystore keys.
   * @param authWitnessProvider - Auth witness provider instance.
   * @param salt - Deployment salt.
   */
  public async precomputeAccountAddress(
    pxe: PXE,
    secretKey: Fr,
    salt: Salt,
    authWitnessProvider: ObsidionAuthenticatorInterface,
  ): Promise<AztecAddress> {
    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
    )

    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      obsidionAccountContractClass,
      salt,
    )
    return accountManager.getAddress()
  }
}
