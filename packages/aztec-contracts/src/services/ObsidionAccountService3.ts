import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  CompleteAddress,
  AztecNode,
  FunctionCall,
} from "@aztec/aztec.js"
import { FunctionSelector, FunctionType } from "@aztec/aztec.js/abi"
import { type Salt } from "@aztec/aztec.js/account"
import { ObsidionAccountContractClass } from "../obsidion3/ObsidionAccountContractClass.js"
import { ObsidionAccountWalletWithKey } from "../obsidion3/ObsidionAccountWalletWithKey.js"
import { ObsidionAccount } from "../obsidion3/ObsidionAccount.js"
import { ObsidionAuthenticatorInterface } from "../obsidion3/authenticators/index.js"
import { ExecutionPayload } from "@aztec/entrypoints/payload"
import { createTxFromPublicCalls } from "../utils/index.js"
import { lazyValue } from "@shield-labs/utils/dist/utils.js"
import { ObsidionAuthWitnessProviderInterface } from "../obsidion2/ObsidionAccountContractClass.js"

type CreateObsidionAccountWalletOptions = {
  salt?: Salt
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

export class ObsidionAccountService3 {
  private pxe: PXE
  private aztecNode: AztecNode

  constructor(pxe: PXE, aztecNode: AztecNode) {
    this.pxe = pxe
    this.aztecNode = aztecNode
  }

  public async createObsidionAccountWallet(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    options: CreateObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWalletWithKey> {
    options.updateStatus?.(`Crafting deployment transaction...`)
    const SALT = options.salt ? new Fr(options.salt) : Fr.random()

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
          deployPayloadPromise: this.getDeployPayloadPromise(accountManager),
          accountClassId: accountManager.getInstance().originalContractClassId,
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
    salt: Salt,
    options: GetObsidionAccountWalletOptions,
  ): Promise<ObsidionAccountWalletWithKey> {
    const precomputedAddress = await this.precomputeAccountAddress(
      this.pxe,
      secretKey,
      salt,
      authWitnessProvider,
    )

    const instance = await this.aztecNode.getContract(precomputedAddress)

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      authWitnessProvider,
      // precomputedAddress,
      // secretKey,
    )

    // const accountManager = await AccountManager.create(
    //   this.pxe,
    //   secretKey,
    //   obsidionAccountContractClass,
    //   salt,
    // )

    // const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    const accountManager = new AccountManager(
      this.pxe,
      secretKey,
      obsidionAccountContractClass,
      salt,
    )

    if (options.register) {
      await accountManager.register()
    }

    const isAuthKeyEverRotated = await authWitnessProvider.getIsAuthKeyEverRotated(this.aztecNode, [
      accountManager.getAddress().toField(),
    ])

    console.log("isAuthKeyEverRotated: ", isAuthKeyEverRotated)

    return new ObsidionAccountWalletWithKey(
      this.pxe,
      new ObsidionAccount(authWitnessProvider, compAddress, await this.pxe.getNodeInfo(), {
        // if the contract is publicly deployed, we don't need to deploy it again
        deployPayloadPromise: (await this.pxe.getContractMetadata(accountManager.getAddress()))
          .isContractPubliclyDeployed
          ? undefined
          : this.getDeployPayloadPromise(accountManager),

        /// TODO: isAuthKeyEverRotated === true -> don't pass accountClassId
        accountClassId: isAuthKeyEverRotated
          ? undefined
          : accountManager.getInstance().originalContractClassId,
      }),
      secretKey,
      this.aztecNode,
      await obsidionAccountContractClass.getContractArtifact(),
      salt,
    )
  }

  private async getDeployPayloadPromise(accountManager: AccountManager): Promise<ExecutionPayload> {
    return (await accountManager.getDeployMethod()).request({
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
