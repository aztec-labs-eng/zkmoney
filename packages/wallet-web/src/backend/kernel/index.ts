/**
 * The `@aztec/accounts/ecdsa` export provides an ECDSA account contract implementation, that uses an ECDSA private key for authentication, and a Grumpkin key for encryption.
 * Consider using this account type when working with integrations with Ethereum wallets.
 *
 * @packageDocumentation
 */
import { AccountManager, type Salt } from "@aztec/aztec.js/account"
import { type AccountWallet, getWallet } from "@aztec/aztec.js/wallet"
import { type PXE } from "@aztec/circuit-types"
import { Fr, AztecAddress, GasSettings } from "@aztec/circuits.js"

import { KernelAccountContract } from "./KernelAccountContract.js"
import { KernelAccountContractArtifact } from "../contracts/KernelAccount.js"
import { KernelAccountWalletWithKey } from "./KernelAccountWalletWithKey.js"
import { KernelAccount } from "./KernelAccount.js"
import { KernelAuthenticatorInterface } from "./authenticators/interfaces.js"
import { WebauthnAuthenticator } from "./authenticators/WebAuthnAuthenticator.js"
import { DeployAccountOptions, FeeJuicePaymentMethod } from "@aztec/aztec.js"
export { KernelAccountContractArtifact }
export * from "./KernelAccountWalletWithKey.js"
export * from "./KernelAccount.js"
export * from "./authenticators"

/**
 * Creates an Account that relies on an ECDSA signing key for authentication.
 * @param pxe - An PXE server instance.
 * @param secretKey - Secret key used to derive all the keystore keys.
 * @param signingPrivateKey - Secp256k1 key used for signing transactions.
 * @param salt - Deployment salt.
 */
export async function getKernelAccount(
  pxe: PXE,
  secretKey: Fr,
  authenticator: KernelAuthenticatorInterface,
  salt?: Salt,
): Promise<AccountManager> {
  console.log("Starting getKernelAccount...")
  try {
    const nodeInfo = await pxe.getNodeInfo()
    console.log("Node info retrieved:", nodeInfo)

    const kernelAccountContract = new KernelAccountContract(authenticator, [
      secretKey,
      new Fr(nodeInfo.l1ChainId),
      new Fr(nodeInfo.protocolVersion),
    ])
    console.log("KernelAccountContract created")

    const accountManager = new AccountManager(pxe, secretKey, kernelAccountContract, salt)
    console.log("AccountManager created")
    return accountManager
  } catch (error) {
    console.error("Error in getKernelAccount:", error)
    throw error
  }
}

/**
 * Gets a wallet for an already registered account using ECDSA signatures.
 * @param pxe - An PXE server instance.
 * @param address - Address for the account.
 * @param signingPrivateKey - ECDSA key used for signing transactions.
 * @returns A wallet for this account that can be used to interact with a contract instance.
 */

// TODO: this should somehow take KernelAccount...?
export async function getKernelWallet(
  pxe: PXE,
  address: AztecAddress,
  authenticator: KernelAuthenticatorInterface,
): Promise<AccountWallet> {
  const nodeInfo = await pxe.getNodeInfo()
  return getWallet(
    pxe,
    address,
    new KernelAccountContract(authenticator, [
      new Fr(nodeInfo.l1ChainId),
      new Fr(nodeInfo.protocolVersion),
    ]),
  )
}

export async function deployAndGetKernelAccountWallet(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt?: Salt,
): Promise<KernelAccountWalletWithKey> {
  console.log("Starting deployAndGetKernelAccountWallet...")
  try {
    const accountManager = await getKernelAccount(pxe, secretKey, authWitnessProvider, salt)
    console.log("accountManager address:", accountManager.getAddress().toString())

    const obsidionAddress = AztecAddress.fromString(
      localStorage.getItem("obsidionAccountAddress") || "",
    )
    console.log("Retrieved obsidionAddress:", obsidionAddress?.toString())

    if (!obsidionAddress) {
      throw new Error("Obsidion address not found in local storage")
    }

    const paymentMethod = new FeeJuicePaymentMethod(obsidionAddress)
    console.log("Created FeeJuicePaymentMethod")

    const currentBaseFees = await pxe.getCurrentBaseFees()
    console.log("Current base fees:", currentBaseFees)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: currentBaseFees,
    })
    console.log("Gas settings created:", gasSettings)

    const options: DeployAccountOptions = {
      fee: { gasSettings, paymentMethod },
      skipPublicDeployment: false,
    }
    console.log("Deploying account with options:", options)

    const deployedAccount = await accountManager.deploy(options).wait()
    console.log(
      "Account deployed successfully:",
      deployedAccount.wallet.getCompleteAddress().address.toString(),
    )

    const nodeInfo = await pxe.getNodeInfo()
    console.log("Retrieved node info for kernel account creation")

    const kernelAccount = new KernelAccountWalletWithKey(
      pxe,
      new KernelAccount(
        authWitnessProvider,
        deployedAccount.wallet.getCompleteAddress(),
        nodeInfo,
        secretKey,
        false,
      ),
      secretKey,
      accountManager.salt,
    )
    console.log("KernelAccountWalletWithKey created")

    await kernelAccount.initialize()
    console.log("KernelAccount initialized successfully")
    return kernelAccount
  } catch (error) {
    console.error("Error in deployAndGetKernelAccountWallet:", error)
    throw error
  }
}

export async function getKernelAccountWalletWithKey(
  pxe: PXE,
  secretKey: Fr,
  authWitnessProvider: KernelAuthenticatorInterface,
  salt?: Salt,
): Promise<KernelAccountWalletWithKey> {
  console.log("getKernelAccountWalletWithKey...")
  console.log("params: ", pxe, secretKey, authWitnessProvider, salt)
  const accountManager: AccountManager = await getKernelAccount(
    pxe,
    secretKey,
    authWitnessProvider,
    salt,
  )

  console.log("secretKey: ", secretKey.toString())
  console.log("accountManager address: ", accountManager.getAddress().toString())

  console.log("salt: ", salt, accountManager.salt)

  return new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
      secretKey,
    ),
    secretKey,
    accountManager.salt,
  )
}

export async function computeAztecAddress(pxe: PXE, secretKey: Fr, salt?: Salt) {
  const dummyAuthenticator = new WebauthnAuthenticator(
    AztecAddress.ZERO,
    "credentialId",
    Buffer.from(""),
  )

  const accountManager: AccountManager = await getKernelAccount(
    pxe,
    secretKey,
    dummyAuthenticator,
    salt,
  )

  console.log(
    "accountManager address in computeAztecAddress: ",
    accountManager.getAddress().toString(),
  )

  return accountManager.getAddress()
}
