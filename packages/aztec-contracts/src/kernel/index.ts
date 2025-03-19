import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  SendMethodOptions,
  PrivateFeePaymentMethod,
  PublicFeePaymentMethod,
  AccountWallet,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { type Salt } from "@aztec/aztec.js/account"
import { KernelAccountContractClass } from "./KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAccountContract, KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface } from "./authenticators/index.js"
import { sendEmptyTxs } from "./utils/helper.js"
import { SHARED_MUTABLE_DELAY } from "./utils/constants.js"
import { getDeployedSponsoredFPCAddress, SponsoredFeePaymentMethod } from "../fee/index.js"

export * from "./utils/index.js"
export * from "./authenticators/index.js"
export {
  KernelAccountContractArtifact,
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
  salt?: Salt,
  feeOps?: FeeOps,
  skipEmptyTx?: boolean,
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
  // Make options undefined on devnet for now.
  // when FPC === deployer, we get a "Cannot overwrite non-empty fee_payer" error only on devnet.
  // skipEmptyTx === true means it's on Devnet and so in that case we don't define options
  // it's totally fine as obsidion deployer has Fee Juice, essentially paying for the deployment.

  // TODO: now that deployer is always obsidion deployer regardless of the network, we don't pass feeOps
  // once we get rid of obsidion deployer, we can uncomment this again
  const options = await constructOptions(pxe, deployer, feeOps, skipEmptyTx)

  try {
    const { constructorArgs } = (await authWitnessProvider.getDeploymentFunctionAndArgs()) ?? []

    const deployTx = await KernelAccountContract.deployWithPublicKeys(
      accountManager.getInstance().publicKeys,
      deployer,
      AztecAddress.fromField(constructorArgs[0] ?? Fr.ZERO),
      constructorArgs[1],
    )
      .send({
        fee: options?.fee,
        contractAddressSalt: SALT,
        universalDeploy: true,
        skipPublicSimulation: true,
      })
      .wait()
    console.log("deployTx: ", deployTx.txHash.toString())

    // just to make sure shared mutable state is updated for testing in local sandbox
    if (!skipEmptyTx) {
      await sendEmptyTxs(deployer, SHARED_MUTABLE_DELAY)
    }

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

const constructOptions = async (
  pxe: PXE,
  deployer: AccountWallet,
  feeOps?: FeeOps,
  skipEmptyTx?: boolean,
): Promise<SendMethodOptions | undefined> => {
  if (feeOps && !skipEmptyTx) {
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })

    if (feeOps.fpcAddress && feeOps.fpcAddress.equals(await getDeployedSponsoredFPCAddress(pxe))) {
      return {
        fee: {
          gasSettings,
          paymentMethod: await SponsoredFeePaymentMethod.new(pxe),
        },
      }
    }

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

    return {
      fee: { gasSettings, paymentMethod },
    }
  }
}
