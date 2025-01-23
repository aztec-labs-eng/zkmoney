import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  CheatCodes,
} from "@aztec/aztec.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { CounterContract } from "@aztec/noir-contracts.js/Counter"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  EcdsaKAuthenticator,
  createKernelAccountWallet,
  getKernelAccountWallet,
  KernelAccountWalletWithKey,
} from "../src/kernel/index.js"
import { KernelAccountContract, EcdsaK256ModuleContract } from "../src/artifacts/index.js"

// pnpm test test/kernel.test.ts

let pxe: PXE
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: EcdsaKAuthenticator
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

  secretKey = Fr.random()
  console.log("secretKey: ", secretKey.toString())

  // instantiate and deploy KernelAccount contract
  kernelAccount = await createKernelAccountWallet(pxe, secretKey, ecdsaAuthWitnessProvider, SALT)

  console.log("kernelAccount: ", kernelAccount.getAddress().toString())

  kernelAccountContract = await KernelAccountContract.at(kernelAccount.getAddress(), kernelAccount)
  console.log("kernelAccountContract: ", kernelAccountContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  // setTimeout(TIMEOUT);
  it("should successfully installed ecdsa authenticator", async () => {
    const isInitialized = await kernelAccountContract.methods.is_initialized().simulate()
    console.log("isInitialized: ", isInitialized)
    expect(isInitialized).toBe(true)

    const isInstalled_Acc = await kernelAccountContract.methods
      .is_authenticator_installed(ecdsaAuthenticatorContract.address)
      .simulate()
    expect(isInstalled_Acc).toBe(true)

    const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
      .is_installed(kernelAccount.getAddress())
      .simulate()
    expect(isInstalled_Mod).toBe(true)

    const signingPublicKey = new Ecdsa().computePublicKey(
      ecdsaAuthWitnessProvider.getSigningPrivateKey(),
    )

    console.log("signingPublicKey: ", signingPublicKey)

    const public_keys = await ecdsaAuthenticatorContract.methods
      .view_public_keys(kernelAccount.getAddress())
      .simulate()

    console.log("public_keys: ", public_keys)

    const contractInstance = await pxe.getContractInstance(kernelAccount.getAddress())
    if (contractInstance) {
      const isClassPubliclyDeployed = await pxe.isContractClassPubliclyRegistered(
        contractInstance.contractClassId,
      )
      console.log("isClassPubliclyDeployed: ", isClassPubliclyDeployed)
    }

    const isContractPubliclyDeployed = await pxe.isContractPubliclyDeployed(
      kernelAccount.getAddress(),
    )
    console.log("isContractPubliclyDeployed: ", isContractPubliclyDeployed)

    // is it fine that a contract is never initialized?
    const isContractInitialized = await pxe.isContractInitialized(kernelAccount.getAddress())
    console.log("isContractInitialized: ", isContractInitialized)
  })

  it.skip("transact with default validator", async () => {
    counter = (await CounterContract.deploy(deployer, 0, kernelAccount.getAddress()).send().wait())
      .contract

    console.log("counter: ", counter.address)

    const countBefore = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()

    console.log("countBefore: ", countBefore)

    const tx = await counter
      .withWallet(kernelAccount)
      .methods.increment(kernelAccount.getAddress(), kernelAccount.getAddress())
      .send()
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const countAfter = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()

    console.log("countAfter: ", countAfter)

    expect(countAfter).toBe(countBefore + 1n)
  })

  it("rotate key", async () => {
    const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const tx = await kernelAccount.rotateSigningKey(newSigningKey)
    console.log("tx: ", tx!.txHash.toString())

    const newPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    console.log("newPubKeys: ", newPubKeys)

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      newSigningKey,
    )

    kernelAccount = await getKernelAccountWallet(pxe, secretKey, ecdsaAuthWitnessProvider, SALT)
  })

  it.skip("key rotation: set new pub key", async () => {
    const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const signingPublicKey = new Ecdsa().computePublicKey(newSigningKey)

    const pub_x: number[] = Array.from(signingPublicKey.slice(0, 32))
    const pub_y: number[] = Array.from(signingPublicKey.slice(32, 64))
    console.log("pub_x: ", pub_x)
    console.log("pub_y: ", pub_y)

    const { debugInfo, status, txHash } = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.set_new_public_key(pub_x, pub_y)
      .send()
      .wait({ debug: true })

    expect(status).toBe(TxStatus.SUCCESS)

    console.log(
      "noteHashes: ",
      debugInfo!.noteHashes.map((noteHash) => noteHash.toString()),
    )

    console.log(
      "nullifiers: ",
      debugInfo!.nullifiers.map((nullifier) => nullifier.toString()),
    )

    const newPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    console.log("newPubKeys: ", newPubKeys)

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      newSigningKey,
    )

    kernelAccount = await getKernelAccountWallet(pxe, secretKey, ecdsaAuthWitnessProvider, SALT)
  })

  // Assertion failed: Failed to get a note 'self.is_some()'
  // if we skip the above `set_new_public_key`, this doesn't fail.
  // this fails because there are two notes at the same storage slot...?
  // or the same note is being read, destroyed, and created twice (in entrypoint and set_new_public_key) ?
  // maybe in the validation of the following, it fetches the old note.
  it.skip("uninstall authenitcator", async () => {
    console.log("ecdsaAuthenticatorContract.address: ", ecdsaAuthenticatorContract.address)
    const tx = await kernelAccountContract
      .withWallet(kernelAccount)
      .methods.uninstall_authenticator(ecdsaAuthenticatorContract.address)
      .send()
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const newPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    console.log("newPubKeys: ", newPubKeys)
  })
})
