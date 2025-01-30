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
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { KernelAccountContractClass } from "./KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface, WebAuthnAuthenticator } from "./authenticators/index.js"
import { GasSettings } from "@aztec/circuits.js"

export * from "./authenticators/index.js"
export {
  KernelAccountContractArtifact,
  KernelAccountContractClass,
  KernelAccountWalletWithKey,
  KernelAccount,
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
  fpcAddress: AztecAddress,
  salt?: Salt,
): Promise<KernelAccountWalletWithKey> {
  console.log("Creating kernel account with params:", {
    secretKey: secretKey.toString(),
    authWitnessProvider: {
      type: authWitnessProvider.constructor.name,
    },
    fpcAddress: fpcAddress.toString(),
    salt: salt?.toString(),
  })

  const accountManager = await AccountManager.create(
    pxe,
    secretKey,
    new KernelAccountContractClass(authWitnessProvider),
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

  const fees = await pxe.getCurrentBaseFees()

  const gasSettings = GasSettings.default({
    maxFeesPerGas: fees,
  })

  const paymentMethod = new PublicFeePaymentMethod(fpcAddress, kernelAccount)

  console.log("fpcAddress in createKernelAccountWallet: ", fpcAddress.toString())

  const options: SendMethodOptions = {
    skipPublicSimulation: true,
    fee: { gasSettings, paymentMethod },
  }

  console.log("Deploying with options:", {
    gasSettings: {
      maxFeesPerGas: gasSettings.maxFeesPerGas.toString(),
    },
    fpcAddress: fpcAddress.toString(),
  })

  try {
    const deployTx = await accountManager.deploy(options).wait()
    console.log("deployTx: ", deployTx.txHash.toString())

    return kernelAccount
  } catch (error: any) {
    console.error("Deploy failed with error:", error)
    // Log the error details if available
    if (error.response) {
      console.error("Response details:", error.response)
    }
    throw error
  }
  return kernelAccount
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
