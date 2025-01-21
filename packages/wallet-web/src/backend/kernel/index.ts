/**
 * The `@aztec/accounts/ecdsa` export provides an ECDSA account contract implementation, that uses an ECDSA private key for authentication, and a Grumpkin key for encryption.
 * Consider using this account type when working with integrations with Ethereum wallets.
 *
 * @packageDocumentation
 */
import { AccountManager, type Salt } from "@aztec/aztec.js/account"
import { type AccountWallet, getWallet } from "@aztec/aztec.js/wallet"
import { type PXE } from "@aztec/circuit-types"
import { Fr, AztecAddress, GasSettings, deriveKeys, NodeInfo } from "@aztec/circuits.js"

import { KernelAccountContract2 } from "./KernelAccountContract.js"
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
import { KernelAccountContract } from "../contracts/KernelAccount"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { deployAndFundFeeJuice } from "src/utils/deployFeeJuice.js"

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
  const nodeInfo = await pxe.getNodeInfo()
  console.log("nodeInfo", nodeInfo)
  const kernelAccountContract = new KernelAccountContract2(authenticator, [
    secretKey,
    new Fr(nodeInfo.l1ChainId),
    new Fr(nodeInfo.protocolVersion),
  ])
  console.log("kernelAccountContract", kernelAccountContract)
  return new AccountManager(pxe, secretKey, kernelAccountContract, salt)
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
    new KernelAccountContract2(authenticator, [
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
  const accountManager = await getKernelAccount(pxe, secretKey, authWitnessProvider, salt)
  const instance = accountManager.getInstance()

  console.log("accountManager: ", accountManager.getAddress().toString())

  const obsidionAddress = AztecAddress.fromString(
    localStorage.getItem("obsidionAccountAddress") || "",
  )
  if (!obsidionAddress) {
    throw new Error("Obsidion address not found in local storage")
  }

  const paymentMethod = new FeeJuicePaymentMethod(obsidionAddress)

  //need a way to sign this transaction. there is no auth module for it, but it is trying to sign it.
  //is something prompting the signer. makes sense that they would have to sign it.

  //TODO::  register the obsidion account in a different pxe instance, it will not be in the same one

  //try to register is as a contract
  await pxe.registerSender(obsidionAddress)

  const currentBaseFees = await pxe.getCurrentBaseFees()
  const gasSettings = GasSettings.default({
    maxFeesPerGas: currentBaseFees,
  })

  const options: DeployAccountOptions = {
    skipClassRegistration: true,
    skipPublicDeployment: true,
    skipInitialization: false,
    fee: { gasSettings, paymentMethod },
  }

  console.log("after options")

  const deployedAccount = await accountManager.deploy(options).wait()
  // const deployedAccount = await accountManager.deploy().wait()
  //issue when we try to pay for the gas fees, its asking for us to sign but we cannot.
  //maybe the account needs to have a private key that auto signs.
  // const pubKeys = deriveKeys(secretKey).publicKeys
  // const deployedAccount = await KernelAccountContract.deployWithPublicKeys(
  //   pubKeys,
  //   obsidionWallet, //figure out how to get this here

  // const chainId: number = (await pxe.getNodeInfo()).l1ChainId
  // const protocolVersion: number = (await pxe.getNodeInfo()).protocolVersion

  // const initHash = poseidon2Hash([secretKey, new Fr(chainId), new Fr(protocolVersion)])

  // const deployedAccount = await KernelAccountContract.deploy(obsidionAccount, initHash)
  //   .send(options)
  //   .wait()

  console.log("deployedAccount", deployedAccount)

  console.log("checkpoint")

  const kernelAccount = new KernelAccountWalletWithKey(
    pxe,
    new KernelAccount(
      authWitnessProvider,
      deployedAccount.wallet.getCompleteAddress(),
      await pxe.getNodeInfo(),
      secretKey,
      false,
    ),
    secretKey,
    accountManager.salt,
  )

  await kernelAccount.initialize()
  return kernelAccount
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
