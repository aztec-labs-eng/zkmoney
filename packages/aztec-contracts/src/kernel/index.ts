import {
  Fr,
  PXE,
  AccountManager,
  AztecAddress,
  PrivateFeePaymentMethod,
  SendMethodOptions,
  PublicFeePaymentMethod,
} from "@aztec/aztec.js"
import { type Salt } from "@aztec/aztec.js/account"
import { DeployAccountMethod } from "./utils/deploy_account_method.js"
import { KernelAccountContractClass } from "./KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface, WebAuthnAuthenticator } from "./authenticators/index.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/circuits.js"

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
  salt?: Salt,
  feeOps?: FeeOps,
): Promise<KernelAccountWalletWithKey> {
  const kernelAccountContractClass = new KernelAccountContractClass(authWitnessProvider)
  console.log("Creating kernel account with params:", {
    secretKey: secretKey.toString(),
    authWitnessProvider: {
      type: authWitnessProvider.constructor.name,
    },
    fpcAddress: feeOps?.fpcAddress?.toString(),
    salt: salt?.toString(),
  })

  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    kernelAccountContractClass,
    salt,
  )

  // Instanciate KernelAccountWalletWithKey
  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    ),
    secretKey,
    salt,
  )
  console.log("KernelAccountWalletWithKey instanciated: ", kernelAccount.getAddress().toString())

  await accountManager.register()

  let options: SendMethodOptions | undefined = undefined

  if (feeOps) {
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })

    const fpcAddress = feeOps.fpcAddress
    const paymentMethod = feeOps.privateFees
      ? new PrivateFeePaymentMethod(fpcAddress, kernelAccount)
      : new PublicFeePaymentMethod(fpcAddress, kernelAccount)

    options = {
      skipPublicSimulation: true,
      fee: { gasSettings, paymentMethod },
    }

    console.log("Deploying with options:", {
      gasSettings: {
        maxFeesPerGas: gasSettings.maxFeesPerGas.toString(),
      },
      fpcAddress: fpcAddress.toString(),
    })
  }

  try {
    const deployMethod = await getAccountDeployMethod(pxe, authWitnessProvider, accountManager)
    const deployTx = await deployMethod
      .send({
        ...options,
        contractAddressSalt: salt ? new Fr(salt) : Fr.random(),
        universalDeploy: true,
      })
      .wait()
    console.log("deployTx: ", deployTx.txHash.toString())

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

export async function computeAztecAddress(pxe: PXE, secretKey: Fr, salt?: Salt) {
  const dummyAuthenticator = new WebAuthnAuthenticator(
    AztecAddress.ZERO,
    "credentialId",
    Buffer.from(""),
  )

  const kernelAccount = await getKernelAccountWallet(pxe, secretKey, dummyAuthenticator, salt)

  console.log(
    "kernelAccount address in computeAztecAddress: ",
    kernelAccount.getAddress().toString(),
  )

  return kernelAccount.getAddress()
}

const getAccountDeployMethod = async (
  pxe: PXE,
  authWitnessProvider: KernelAuthenticatorInterface,
  accountManager: AccountManager,
) => {
  const deployer = (await getDeployedTestAccountsWallets(pxe))[0]!

  const kernelAccountDeployMethod = new DeployAccountMethod(
    authWitnessProvider,
    accountManager.getInstance().publicKeys,
    deployer,
    KernelAccountContractArtifact,
    (await authWitnessProvider.getDeploymentArgs()) ?? [],
    "constructor",
    "entrypoint",
  )

  return kernelAccountDeployMethod
}
