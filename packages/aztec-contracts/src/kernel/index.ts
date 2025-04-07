import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
  AccountWallet,
  FeeJuicePaymentMethod,
  BatchCall,
  DeployOptions,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { type Salt } from "@aztec/aztec.js/account"
import { KernelAccountContractClass } from "./KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAccountWithEmailContract, KernelAccountWithEmailContractArtifact } from "../artifacts/KernelAccountWithEmail.js"
import { KernelAuthenticatorInterface } from "./authenticators/index.js"
import { sendEmptyTxs } from "./utils/helper.js"
import { SHARED_MUTABLE_DELAY } from "./utils/constants.js"
import { padDeploymentArgs } from "./utils/padder.js"
import { getDeployedSponsoredFPCAddress, getSponsoredFeePaymentMethod } from "../fee/index.js"
import { FeeOptions } from "@aztec/entrypoints/interfaces"
import { debug } from "console"

export * from "./utils/index.js"
export * from "./authenticators/index.js"
export {
  KernelAccountWithEmailContractArtifact,
  KernelAccountContractClass,
  KernelAccountWalletWithKey,
  KernelAccount,
}

type FeeOps = {
  fpcAddress: AztecAddress
  privateFees?: boolean
}

/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param fpcAddress - Obsidian FPC address paying for the fees.
 * @param salt - Deployment salt. optional.
 */
export async function createKernelAccountWallet(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  deployer: AccountWallet,
  signingPubkeys: Buffer,
  salt?: Salt,
  feeOps?: FeeOps,
  isDevnet?: boolean,
): Promise<KernelAccountWalletWithKey> {
  const SALT = salt ? new Fr(salt) : Fr.random()

  const kernelAccountContractClass = new KernelAccountContractClass(authWitnessProvider)
  console.log("Creating kernel account with params:", {
    secretKey: secretKey.toString(),
    authWitnessProvider: {
      type: authWitnessProvider.constructor.name,
    },
    fpcAddress: feeOps?.fpcAddress?.toString(),
    salt: SALT?.toString(),
  })

  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    kernelAccountContractClass,
    SALT,
  )

  console.log("accountManager: ", accountManager.getAddress().toString())

  // Instanciate KernelAccountWalletWithKey
  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    ),
    secretKey,
    SALT,
  )
  console.log("KernelAccountWalletWithKey instanciated: ", kernelAccount.getAddress().toString())

  await accountManager.register()

  //register the account and stuff

  
  // Make options undefined on devnet for now.
  // when FPC === deployer, we get a "Cannot overwrite non-empty fee_payer" error only on devnet.
  // skipEmptyTx === true means it's on Devnet and so in that case we don't define options
  // it's totally fine as obsidion deployer has Fee Juice, essentially paying for the deployment.

  // TODO: now that deployer is always obsidion deployer regardless of the network, we don't pass feeOps
  // once we get rid of obsidion deployer, we can uncomment this again
  const feeOptions = await constructFeeOptions(pxe, deployer, feeOps, isDevnet)
  console.log("feeOptions: ", feeOptions)

  try {
    const { constructorArgs } = (await authWitnessProvider.getDeploymentFunctionAndArgs()) ?? []

    const deployRequest = await KernelAccountWithEmailContract.deployWithPublicKeys(
      accountManager.getInstance().publicKeys,
      deployer,
      AztecAddress.fromField(constructorArgs[0] ?? Fr.ZERO),
      constructorArgs[1]       
    ).send({
      fee: feeOptions,
      contractAddressSalt: SALT,
      universalDeploy: true,
    }).wait()

    // console.log("deployRequest: ", deployRequest.contract.address)
    // //check the account manager address
    // console.log("accountManager address: ", accountManager.getAddress().toString())

    // //other transaction will be calling the default "constructor_no_email"
    // console.log("adding email")
    // // console.log("signingPubkeys: ", signingPubkeys)

    // //maybe create an instance with the kernel account
    // const kernelAccountInstance = await KernelAccountWithEmailContract.at(deployRequest.contract.address, await accountManager.getWallet())
    // // console.log("kernelAccountInstance: ", kernelAccountInstance)
    // //need to figure out this self is some problem
    // console.log("kernelAccountInstance successfully created")

    // const constructorNoEmailTxCall = await kernelAccountInstance.methods
    //   .init_just_test(true).send({
    //     fee: feeOptions,
    //   }).wait()

    // console.log("constructor called successfully")

    // const constructorNoEmailTxCall = await deployRequest.contract.withWallet(kernelAccount).methods
    //   .constructor_no_email(authWitnessProvider.getAddress(), padDeploymentArgs(signingPubkeys)).send({
    //     fee: feeOptions,
    //   }).wait()

    //maybe we can call two different transactions, only the account can call the "constructor anyway"


    // just to make sure shared mutable state is updated for testing in local sandbox
    //these are causing a failure in multiple PXE tests as proving is disabled,
    // if (!isDevnet) {
    //   await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)
    // }

    return kernelAccount
  } catch (error: any) {
    console.error("Deploy failed with error:", error)
    if (error.response) {
      console.error("Response details:", error.response)
    }
    throw error
  }
}

/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param salt - Deployment salt. optional.
 */
export async function getKernelAccountWallet(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt?: Salt,
): Promise<KernelAccountWalletWithKey> {
  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    new KernelAccountContractClass(authWitnessProvider),
    salt,
  )

  return new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    ),
    secretKey,
    salt,
  )
}

/**
 * Precomputes the account address for a given secret key and salt.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param authWitnessProvider - Auth witness provider instance.
 * @param salt - Deployment salt.
 */
export async function precomputeAccountAddress(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt: Salt,
): Promise<AztecAddress> {
  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    new KernelAccountContractClass(authWitnessProvider),
    salt,
  )
  return accountManager.getAddress()
}

/**
 * Constructs the options for the deploy transaction.
 * @param pxe - An PXE server instance.
 * @param deployer - The deployer account.
 * @param feeOps - The fee options.
 * @param skipEmptyTx - Whether to skip the empty transaction.
 */
export const constructFeeOptions = async (
  pxe: PXE,
  deployer: AccountWallet,
  feeOps?: FeeOps,
  isDevnet?: boolean,
): Promise<FeeOptions | undefined> => {
  if (!feeOps) {
    console.log("constructFeeOptions: No fee options provided, using default fee payment method")
    return undefined
  }

  const fees = await pxe.getCurrentBaseFees()
  const gasSettings = GasSettings.default({
    maxFeesPerGas: fees,
  })

  // if fpc address is the same as the deployer, use the fee juice payment method
  // e.g. obsidion deployer fpc
  if (feeOps.fpcAddress.equals(deployer.getAddress())) {
    return {
      gasSettings,
      paymentMethod: new FeeJuicePaymentMethod(feeOps.fpcAddress),
    }
    // if fpc address is the same as the deployed sponsored fpc, use the sponsored fee payment method
  } else if (feeOps.fpcAddress.equals(await getDeployedSponsoredFPCAddress(pxe)) && !isDevnet) {
    return {
      gasSettings,
      paymentMethod: await getSponsoredFeePaymentMethod(pxe),
    }
  }

  // otherwise, use the private or public fee payment method
  // as long as obsidion deployer == our fpc, we probably don't reach here
  const fpcAddress = feeOps.fpcAddress
  const paymentMethod = feeOps.privateFees
    ? new PrivateFeePaymentMethod(fpcAddress, deployer)
    : new PublicFeePaymentMethod(fpcAddress, deployer)

  console.log("Deploying with options:", {
    gasSettings: {
      maxFeesPerGas: gasSettings.maxFeesPerGas.toString(),
    },
    fpcAddress: fpcAddress.toString(),
  })

  return { gasSettings, paymentMethod }
}