import {
  Fr,
  AccountWallet,
  BatchCall,
  DeployOptions,
  PXE,
  FunctionCall,
  AccountManager,
  SendMethodOptions,
  PublicFeePaymentMethod,
  AztecAddress,
} from "@aztec/aztec.js"
import { type Salt } from "@aztec/aztec.js/account"
import { DeployAccountMethod } from "node_modules/@aztec/aztec.js/dest/account_manager/deploy_account_method.js"

import { KernelAccountContractClass } from "./KernelAccountContractClass.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAccountContract, KernelAccountContractArtifact } from "../artifacts/KernelAccount.js"
import { KernelAuthenticatorInterface } from "./authenticators/index.js"
import { AuthType } from "./utils/constants.js"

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
 * @param salt - Deployment salt. optional.
 */
export async function createKernelAccountWallet(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  fpcAddress: AztecAddress,
  salt?: Salt,
): Promise<KernelAccountWalletWithKey> {
  const kernelAccountContractClass = new KernelAccountContractClass(authWitnessProvider)
  const accountManager = new AccountManager(pxe, secretKey, kernelAccountContractClass, salt)
  const wallet = await accountManager.getWallet()
  console.log("Obsidion Wallet Address: ", wallet.getAddress().toString())

  // Instanciate KernelAccountWalletWithKey
  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      wallet.getCompleteAddress(),
      await pxe.getNodeInfo(),
      AuthType.INIT,
    ),
    secretKey,
    salt,
  )
  console.log("KernelAccountWalletWithKey instanciated: ", kernelAccount.getAddress().toString())

  // Prepare calls for the deploy and install authenticator
  const deployAccountCalls = await getDeployAccountCalls(authWitnessProvider, accountManager)
  const installAuthenticatorCall = await getInstallAuthenticatorCall(wallet, authWitnessProvider)

  // register account & contract on PXE
  await accountManager.register()

  //payment options
  const paymentMethod = new PublicFeePaymentMethod(fpcAddress, kernelAccount)
  const options: SendMethodOptions = {
    fee: { paymentMethod },
  }

  // batched calls = [register, deploy, install_authenticator]
  const deployBatchTx = await new BatchCall(kernelAccount, [
    ...deployAccountCalls,
    installAuthenticatorCall,
  ])
    .send(options)
    .wait()
  console.log("deployBatchTx: ", deployBatchTx.txHash.toString())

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
  const kernelAccountContract = new KernelAccountContractClass(authWitnessProvider)
  const accountManager = new AccountManager(pxe, secretKey, kernelAccountContract, salt)

  return new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    ),
    secretKey,
    salt,
  )
}

/**
 * Get the install authenticator method for the kernel account contract
 * @param wallet - The wallet instance
 * @param authWitnessProvider - The auth witness provider instance
 * @returns The install authenticator call
 */
export const getInstallAuthenticatorCall = async (
  wallet: AccountWallet,
  authWitnessProvider: KernelAuthenticatorInterface,
): Promise<FunctionCall> => {
  const kernelAccountContract = await KernelAccountContract.at(wallet.getAddress(), wallet)
  const installAuthenticatorMethod = kernelAccountContract.methods
    .install_authenticator(authWitnessProvider.getAddress(), authWitnessProvider.getInstallParams())
    .request()

  return installAuthenticatorMethod
}

/**
 * Get the deploy account calls for the kernel account contract
 * @param authWitnessProvider - The auth witness provider instance
 * @param accountManager - The account manager instance
 * @returns The deploy account calls
 */
export const getDeployAccountCalls = async (
  authWitnessProvider: KernelAuthenticatorInterface,
  accountManager: AccountManager,
): Promise<FunctionCall[]> => {
  // not using accountManager.getDeployMethod() because it doesn't allow to specify "constructorNameOrArtifact"
  const kernelAccountDeployMethod = new DeployAccountMethod(
    authWitnessProvider,
    accountManager.getInstance().publicKeys,
    await accountManager.getWallet(),
    KernelAccountContractArtifact,
    [],
    undefined, // make this undefined to ignore constructor
    "entrypoint",
  )
  const kernelAccountDeployRequest = await kernelAccountDeployMethod.request({
    contractAddressSalt: accountManager.salt, // to derive the same address as the one with wallet/accountManager
    universalDeploy: true, // avoid using SignerlessWallet
  } as DeployOptions)

  return kernelAccountDeployRequest.calls
}
