import { beforeAll, it, describe, expect } from "vitest"
import { Fr, PXE, createPXEClient, AccountWalletWithSecretKey, TxStatus } from "@aztec/aztec.js"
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
import { DepositContract } from "../src/artifacts/Deposit.js"
import { sendEmptyTx } from "../src/kernel/utils/index.js"

// pnpm test test/kernel.test.ts

let pxe: PXE
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: KernelAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let kernelAccount: KernelAccountWalletWithKey
let kernelAccountContract: KernelAccountContract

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
  console.log("SALT: ", SALT.toString())

  // instantiate and deploy KernelAccount contract
  kernelAccount = await createKernelAccountWallet(pxe, secretKey, ecdsaAuthWitnessProvider, SALT)

  // process 1 block to make sure the change is reflected
  await advanceBlock()

  console.log("kernelAccount: ", kernelAccount.getAddress().toString())

  kernelAccountContract = await KernelAccountContract.at(kernelAccount.getAddress(), kernelAccount)
  console.log("kernelAccountContract: ", kernelAccountContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  it("should successfully installed ecdsa authenticator", async () => {
    const isInstalled_Acc = await kernelAccountContract.methods
      .is_authenticator_enabled(ecdsaAuthenticatorContract.address)
      .simulate()
    expect(isInstalled_Acc).toBe(true)

    const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
      .is_installed(kernelAccount.getAddress())
      .simulate()
    expect(isInstalled_Mod).toBe(true)

    const signingPublicKey = new Ecdsa().computePublicKey(ecdsaAuthWitnessProvider.getAuthKey())

    console.log("signingPublicKey: ", signingPublicKey)

    const public_keys = await ecdsaAuthenticatorContract.methods
      .view_public_keys(kernelAccount.getAddress())
      .simulate()

    console.log("public_keys: ", public_keys)

    const contractInstance = await pxe.getContractInstance(kernelAccount.getAddress())
    if (!contractInstance) return
    const isClassPubliclyRegistered = await pxe.isContractClassPubliclyRegistered(
      contractInstance.contractClassId,
    )
    console.log("isClassPubliclyRegistered: ", isClassPubliclyRegistered)
    expect(isClassPubliclyRegistered).toBe(true)

    const isContractPubliclyDeployed = await pxe.isContractPubliclyDeployed(
      kernelAccount.getAddress(),
    )
    console.log("isContractPubliclyDeployed: ", isContractPubliclyDeployed)
    expect(isContractPubliclyDeployed).toBe(true)

    // is it fine that a contract is never initialized?
    const isContractInitialized = await pxe.isContractInitialized(kernelAccount.getAddress())
    console.log("isContractInitialized: ", isContractInitialized)
    expect(isContractInitialized).toBe(true)
  })

  it("transact with ecdsa authenticator", async () => {
    const counter = (
      await CounterContract.deploy(deployer, 0, kernelAccount.getAddress()).send().wait()
    ).contract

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

  it("transact with private authwit", async () => {
    const depositContract = (await DepositContract.deploy(deployer).send().wait()).contract
    console.log("depositContract: ", depositContract.address)

    const tokenContract = (
      await TokenContract.deploy(kernelAccount, kernelAccount.getAddress(), "Token", "TKN", 18)
        .send()
        .wait()
    ).contract

    console.log("token: ", tokenContract.address)

    await tokenContract.methods
      .mint_to_private(kernelAccount.getAddress(), kernelAccount.getAddress(), 1000e18)
      .send()
      .wait()

    const kernel_balance = await tokenContract.methods
      .balance_of_private(kernelAccount.getAddress())
      .simulate()
    console.log("kernel_balance: ", kernel_balance)

    const nonce = Fr.random()
    const depositCall = depositContract
      .withWallet(kernelAccount)
      .methods.deposit_private(kernelAccount.getAddress(), 1e18, nonce, tokenContract.address)

    const intentAction = {
      caller: depositContract.address,
      action: tokenContract.methods.transfer_in_private(
        kernelAccount.getAddress(),
        depositContract.address,
        1e18,
        nonce,
      ),
    }

    await kernelAccount.createAuthWit(intentAction)

    const tx = await depositCall.send().wait()

    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(kernelAccount)
      .methods.balance_of_private(kernelAccount.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(kernel_balance - BigInt(1e18))
  })

  it("rotate key", async () => {
    const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    await kernelAccount.rotateAuthKey(newSigningKey)

    // process 1 block to make sure the change is reflected
    await advanceBlock()

    const newPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    // should be different key values
    console.log("newPubKeys: ", newPubKeys)

    const signingPubKeys = await new Ecdsa().computePublicKey(newSigningKey)
    const signingPubKeysX = Array.from(signingPubKeys.subarray(0, 32), (byte) => BigInt(byte))
    const signingPubKeysY = Array.from(signingPubKeys.subarray(32, 64), (byte) => BigInt(byte))

    const fetchedPubkey = {
      x: signingPubKeysX,
      y: signingPubKeysY,
    }

    expect(arePubkeysEqual(fetchedPubkey, newPubKeys)).toBe(true)
  })

  it("uninstall", async () => {
    await kernelAccount.uninstallAuthenticator()

    // process 1 block to make sure the change is reflected
    await advanceBlock()

    const zeroPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    // should be empty key values
    console.log("zeroPubKeys: ", zeroPubKeys)

    const expectedZeroPubKeys = {
      x: Array(32).fill(BigInt(0)),
      y: Array(32).fill(BigInt(0)),
    }

    expect(arePubkeysEqual(expectedZeroPubKeys, zeroPubKeys)).toBe(true)
  })

  it.skip("install different authenticator", async () => {
    // await kernelAccount.installAuthenticator()
    // // process 1 block to make sure the change is reflected
    // await advanceBlock()
  })

  it.skip("re-install the same authenticator", async () => {
    // TODO: this only works if another authenticator is installed and
    // authwit generation/validation has be performed with another authenticator

    // re-install the original ecdsa authenticator
    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )
    await kernelAccount.installAuthenticator(ecdsaAuthWitnessProvider)

    // process 1 block to make sure the change is reflected
    await advanceBlock()

    const signingPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()

    const _originalPubKeys = await new Ecdsa().computePublicKey(
      ecdsaAuthWitnessProvider.getAuthKey(),
    )
    const originalPubKeysX = Array.from(_originalPubKeys.subarray(0, 32), (byte) => BigInt(byte))
    const originalPubKeysY = Array.from(_originalPubKeys.subarray(32, 64), (byte) => BigInt(byte))

    const originalPubKeys = {
      x: originalPubKeysX,
      y: originalPubKeysY,
    }

    expect(arePubkeysEqual(signingPubKeys, originalPubKeys)).toBe(true)
  })
})

const advanceBlock = async (delay: number = 5000) => {
  await sendEmptyTx(deployer)
  await new Promise((resolve) => setTimeout(resolve, delay))
}

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
function arePubkeysEqual(
  pubkey1: { x: bigint[]; y: bigint[] },
  pubkey2: { x: bigint[]; y: bigint[] },
): boolean {
  if (pubkey1.x.length !== 32 || pubkey1.y.length !== 32) {
    throw new Error("pubkey1 has invalid length")
  }

  if (pubkey2.x.length !== 32 || pubkey2.y.length !== 32) {
    throw new Error("pubkey2 has invalid length")
  }

  for (let i = 0; i < 32; i++) {
    if (pubkey1.x[i] !== pubkey2.x[i] || pubkey1.y[i] !== pubkey2.y[i]) {
      return false
    }
  }

  return true
}
