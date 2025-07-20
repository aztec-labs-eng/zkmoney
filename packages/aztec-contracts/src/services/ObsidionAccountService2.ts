import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
  AccountWallet,
  FeeJuicePaymentMethod,
  CompleteAddress,
  AztecNode,
  BatchCall,
  ContractFunctionInteraction,
  ContractArtifact,
  FunctionAbi,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { FeeOptions } from "@aztec/entrypoints/interfaces"
import { type Salt } from "@aztec/aztec.js/account"
import { ObsidionAccountContractClass } from "../obsidion2/ObsidionAccountContractClass.js"
import { ObsidionAccountWalletWithKey } from "../obsidion2/ObsidionAccountWalletWithKey.js"
import { ObsidionAccount } from "../obsidion2/ObsidionAccount.js"
import { ObsidionAuthenticatorInterface } from "../obsidion2/authenticators/index.js"
import { EmailParams, FEE_MULTIPLIER } from "../utils/index.js"
import { getDeployedSponsoredFPCAddress, getSponsoredFeePaymentMethod } from "../fee/index.js"
import { createAsyncTransaction } from "../utils/helper.js"

type FeeOps = {
  fpcAddress: AztecAddress
  privateFees?: boolean
}

type CreateObsidionAccountWalletOptions = {
  emailParams?: EmailParams
  salt?: Salt
  feeOps?: FeeOps
  timeout?: number
  extraFuncInteractions?: ContractFunctionInteraction[]
  updateStatus?: (status: string) => void
}

type GetObsidionAccountWalletOptions = {
  completeAddress?: CompleteAddress
  register?: boolean
  emailParams?: EmailParams // TODO: not sure if this is needed anymore
}
/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param fpcAddress - Obsidian FPC address paying for the fees.
 * @param salt - Deployment salt. optional.
 */

export class ObsidionAccountService2 {
  private pxe: PXE
  private aztecNode: AztecNode

  constructor(pxe: PXE, aztecNode: AztecNode) {
    this.pxe = pxe
    this.aztecNode = aztecNode
  }

  public async createObsidionAccountWallet(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    deployer: AccountWallet,
    options: CreateObsidionAccountWalletOptions,
  ): Promise<{
    obsidionAccount: ObsidionAccountWalletWithKey
    txHash: Promise<string>
    txPromise: Promise<any>
  }> {
    options.updateStatus?.(`Crafting deployment transaction...`)
    const SALT = options.salt ? new Fr(options.salt) : Fr.random()

    console.log("Creating obsidion account with params:", {
      secretKey: secretKey.toString(),
      authWitnessProvider: {
        type: authWitnessProvider.constructor.name,
      },
      deployer: deployer.getAddress().toString(),
      fpcAddress: options.feeOps?.fpcAddress?.toString(),
      salt: SALT?.toString(),
      emailParams: options.emailParams,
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

    console.log(
      "accountManager partial address: ",
      (await accountManager.getCompleteAddress()).partialAddress.toString(),
    )

    console.log("accountManager: ", accountManager.getAddress().toString())
    await accountManager.register()

    // Instanciate ObsidionAccountWalletWithKey
    const obsidionAccount = new ObsidionAccountWalletWithKey(
      this.pxe,
      new ObsidionAccount(
        authWitnessProvider,
        await accountManager.getCompleteAddress(),
        await this.pxe.getNodeInfo(),
        accountManager.getInstance().originalContractClassId,
      ),
      secretKey,
      this.aztecNode,
      await obsidionAccountContractClass.getContractArtifact(),
      SALT,
    )

    console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())
    // Make options undefined on devnet for now.
    // when FPC === deployer, we get a "Cannot overwrite non-empty fee_payer" error only on devnet.
    // skipEmptyTx === true means it's on Devnet and so in that case we don't define options
    // it's totally fine as obsidion deployer has Fee Juice, essentially paying for the deployment.

    // TODO: now that deployer is always obsidion deployer regardless of the network, we don't pass feeOps
    // once we get rid of obsidion deployer, we can uncomment this again

    try {
      const artifact = await obsidionAccountContractClass.getContractArtifact()

      // TODO: this is not needed anymore,
      // Instead, we should call "deploy()" on ContractInstanceDeployer,
      // which will also be unnecessary once we have DelayedPrivateMutbale btw
      const constructorAbi = getContractFunctionAbi("constructor", artifact)
      const constructorCall = new ContractFunctionInteraction(
        obsidionAccount,
        accountManager.getAddress(),
        constructorAbi!,
        (await obsidionAccountContractClass.getDeploymentFunctionAndArgs()).constructorArgs,
      )

      options.updateStatus?.(`Applying fee sponsorship...`)
      let feeOptions = await this.constructFeeOptions(obsidionAccount, options.feeOps)
      console.log("feeOptions: ", feeOptions)

      const asyncTx = createAsyncTransaction(
        async () => {
          const batchTx = new BatchCall(obsidionAccount, [
            constructorCall,
            ...(options.extraFuncInteractions ?? []),
          ])

          options.updateStatus?.(`Proving transaction...`)

          const provenTx = await batchTx.prove({
            fee: feeOptions,
          })

          options.updateStatus?.(`Sending transaction...`)

          const sentTx = provenTx.send()
          const txHash = await sentTx.getTxHash()

          return { sentTx, txHash: txHash.toString() }
        },
        async ({ sentTx }) => {
          const deployTx = await sentTx.wait({
            timeout: options.timeout,
          })

          console.log("deployTx: ", deployTx.txHash.toString())
          return deployTx
        },
      )

      return {
        obsidionAccount,
        txHash: asyncTx.txHash,
        txPromise: asyncTx.txPromise,
      }
    } catch (error: any) {
      console.error("Deploy failed with error:", error)
      if (error.response) {
        console.error("Response details:", error.response)
      }
      throw error
    }
  }

  public async getObsidionAccountWallet(
    secretKey: Fr,
    authWitnessProvider: ObsidionAuthenticatorInterface,
    salt: Salt,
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
    const compAddress = options.completeAddress ?? (await accountManager.getCompleteAddress())

    if (options.register) {
      await accountManager.register()
    }

    return new ObsidionAccountWalletWithKey(
      this.pxe,
      new ObsidionAccount(authWitnessProvider, compAddress, await this.pxe.getNodeInfo()),
      secretKey,
      this.aztecNode,
      await obsidionAccountContractClass.getContractArtifact(),
      salt,
    )
  }

  /**
   * Constructs the options for the deploy transaction.
   * @param pxe - An PXE server instance.
   * @param deployer - The deployer account.
   * @param feeOps - The fee options.
   * @param skipEmptyTx - Whether to skip the empty transaction.
   */
  public async constructFeeOptions(
    deployer: AccountWallet,
    feeOps?: FeeOps,
    isDevnet?: boolean,
  ): Promise<FeeOptions | undefined> {
    if (!feeOps) {
      console.log("constructFeeOptions: No fee options provided, using default fee payment method")
      return undefined
    }

    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await this.pxe.getCurrentBaseFees()).mul(FEE_MULTIPLIER),
    })

    // if fpc address is the same as the deployer, use the fee juice payment method
    // e.g. obsidion deployer fpc
    if (feeOps.fpcAddress.equals(deployer.getAddress())) {
      return {
        gasSettings,
        paymentMethod: new FeeJuicePaymentMethod(feeOps.fpcAddress),
      }
      // if fpc address is the same as the deployed sponsored fpc, use the sponsored fee payment method
    } else if (
      feeOps.fpcAddress.equals(await getDeployedSponsoredFPCAddress(this.pxe)) &&
      !isDevnet
    ) {
      return {
        gasSettings,
        paymentMethod: await getSponsoredFeePaymentMethod(this.pxe),
      }
    }

    // otherwise, use the private or public fee payment method
    // as long as obsidion deployer == our fpc, we probably don't reach here
    const fpcAddress = feeOps.fpcAddress
    const paymentMethod = feeOps.privateFees
      ? new PrivateFeePaymentMethod(fpcAddress, deployer)
      : new PublicFeePaymentMethod(fpcAddress, deployer)

    return { gasSettings, paymentMethod }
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

export function getContractFunctionAbi(
  functionName: string,
  contractArtifact: ContractArtifact,
): FunctionAbi | undefined {
  return (
    contractArtifact.functions.find((f) => f.name === functionName) ??
    contractArtifact.nonDispatchPublicFunctions.find((f) => f.name === functionName)
  )
}
