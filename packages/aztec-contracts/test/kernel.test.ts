import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  computeAuthWitMessageHash,
} from "@aztec/aztec.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { CounterContract } from "@aztec/noir-contracts.js/Counter"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  EcdsaKAuthenticator,
  createKernelAccountWallet,
  KernelAccountWalletWithKey,
  KernelAuthenticatorInterface,
} from "../src/kernel/index.js"
import { KernelAccountContract, EcdsaK256ModuleContract } from "../src/artifacts/index.js"
// pnpm test test/kernel.test.ts

let pxe: PXE
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: KernelAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let kernelAccount: KernelAccountWalletWithKey
let kernelAccountContract: KernelAccountContract

let counter: CounterContract
let ecdsaSigningKey: Buffer
let secretKey: Fr

const SALT = Fr.random()

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  deployer = (await getDeployedTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress())

  // deploy Validators
  ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
    .contract

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())

  ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

  ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
    ecdsaAuthenticatorContract.address,
    ecdsaSigningKey,
  )

  // secretKey = Fr.random()

  secretKey = deployer.getSecretKey()
  console.log("secretKey: ", secretKey.toString())
  console.log("SALT: ", SALT.toString())

  // instantiate and deploy KernelAccount contract
  kernelAccount = await createKernelAccountWallet(pxe, secretKey, ecdsaAuthWitnessProvider, SALT)

  console.log("kernelAccount: ", kernelAccount.getAddress().toString())

  kernelAccountContract = await KernelAccountContract.at(kernelAccount.getAddress(), kernelAccount)
  console.log("kernelAccountContract: ", kernelAccountContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  // it("should successfully installed ecdsa authenticator", async () => {
  //   const isInstalled_Acc = await kernelAccountContract.methods
  //     .is_authenticator_installed(ecdsaAuthenticatorContract.address)
  //     .simulate()
  //   expect(isInstalled_Acc).toBe(true)

  //   const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
  //     .is_installed(kernelAccount.getAddress())
  //     .simulate()
  //   expect(isInstalled_Mod).toBe(true)

  //   const signingPublicKey = new Ecdsa().computePublicKey(ecdsaAuthWitnessProvider.getAuthKey())

  //   console.log("signingPublicKey: ", signingPublicKey)

  //   const public_keys = await ecdsaAuthenticatorContract.methods
  //     .view_public_keys(kernelAccount.getAddress())
  //     .simulate()

  //   console.log("public_keys: ", public_keys)

  //   /// NOTE: isContractClassPubliclyRegistered and isContractPubliclyDeployed seem to be broken
  //   /// always return false even if the contract is registered and deployed
  //   const contractInstance = await pxe.getContractInstance(kernelAccount.getAddress())
  //   if (!contractInstance) return
  //   const isClassPubliclyRegistered = await pxe.isContractClassPubliclyRegistered(
  //     contractInstance.contractClassId,
  //   )
  //   console.log("isClassPubliclyRegistered: ", isClassPubliclyRegistered)
  //   // expect(isClassPubliclyRegistered).toBe(true)

  //   const isContractPubliclyDeployed = await pxe.isContractPubliclyDeployed(
  //     kernelAccount.getAddress(),
  //   )
  //   console.log("isContractPubliclyDeployed: ", isContractPubliclyDeployed)
  //   // expect(isContractPubliclyDeployed).toBe(true)

  //   // is it fine that a contract is never initialized?
  //   const isContractInitialized = await pxe.isContractInitialized(kernelAccount.getAddress())
  //   console.log("isContractInitialized: ", isContractInitialized)
  //   // expect(isContractInitialized).toBe(true)
  // })

  // it("transact with default validator", async () => {
  //   counter = (await CounterContract.deploy(deployer, 0, kernelAccount.getAddress()).send().wait())
  //     .contract

  //   console.log("counter: ", counter.address)

  //   const countBefore = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()
  //   console.log("countBefore: ", countBefore)

  //   const tx = await counter
  //     .withWallet(kernelAccount)
  //     .methods.increment(kernelAccount.getAddress(), kernelAccount.getAddress())
  //     .send()
  //     .wait()

  //   expect(tx.status).toBe(TxStatus.SUCCESS)

  //   const countAfter = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()
  //   console.log("countAfter: ", countAfter)

  //   expect(countAfter).toBe(countBefore + 1n)
  // })

  // it("rotate key", async () => {
  //   const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  //   const tx = await kernelAccount.rotateAuthKey(newSigningKey)
  //   console.log("tx: ", tx!.txHash.toString())

  //   await new Promise((resolve) => setTimeout(resolve, 5000))

  //   const newPubKeys = await ecdsaAuthenticatorContract
  //     .withWallet(kernelAccount)
  //     .methods.view_public_keys(kernelAccount.getAddress())
  //     .simulate()
  //   // should be different key values
  //   console.log("newPubKeys: ", newPubKeys)
  // })

  // it("uninstall", async () => {
  //   const tx = await kernelAccount.uninstallAuthenticator()
  //   console.log("tx: ", tx!.txHash.toString())

  //   await new Promise((resolve) => setTimeout(resolve, 5000))

  //   const newPubKeys = await ecdsaAuthenticatorContract
  //     .withWallet(kernelAccount)
  //     .methods.view_public_keys(kernelAccount.getAddress())
  //     .simulate()
  //   // should be empty key values
  //   console.log("newPubKeys: ", newPubKeys)
  // })

  it("transfer in private ( with private authwit )", async () => {
    const tokenContract = (
      await TokenContract.deploy(deployer, deployer.getAddress(), "Token", "TKN", 18).send().wait()
    ).contract

    console.log("token: ", tokenContract.address)

    await tokenContract.methods
      .mint_to_private(deployer.getAddress(), deployer.getAddress(), 1000e18)
      .send()
      .wait()

    await tokenContract.methods
      .transfer_in_private(deployer.getAddress(), kernelAccount.getAddress(), 10e18, 0)
      .send()
      .wait()

    const call = tokenContract
      .withWallet(deployer)
      .methods.transfer_in_private(
        kernelAccount.getAddress(),
        deployer.getAddress(),
        1e18,
        Fr.random(),
      )

    const intentAction = {
      caller: deployer.getAddress(),
      action: call,
    }

    const authwit = await kernelAccount.createAuthWit(intentAction)
    await deployer.addAuthWitness(authwit)
    deployer.setScopes([deployer.getAddress(), kernelAccount.getAddress()])

    const balanceBefore = await tokenContract.methods
      .balance_of_private(deployer.getAddress())
      .simulate()
    console.log("balanceBefore: ", balanceBefore)

    const tx = await call.send().wait()

    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract.methods
      .balance_of_private(deployer.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(balanceBefore - 1e18)
  })
})
