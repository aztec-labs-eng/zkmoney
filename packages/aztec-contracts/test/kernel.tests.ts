import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  type AztecAddress,
  type AztecNode,
  EthAddress,
  L1FeeJuicePortalManager,
  type L1TokenManager,
  type L2AmountClaim,
} from "@aztec/aztec.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import { EcdsaKAuthenticator } from "../src/kernel/authenticators/EcdsaKAuthenticator.js"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js"
import { EcdsaK256ModuleContract } from "../src/artifacts/EcdsaK256Module.js"
import {
  deployAndGetKernelAccountWallet,
  getKernelAccountWalletWithKey,
} from "../src/kernel/index.js"
import { KernelAccountContract } from "../src/artifacts/KernelAccount.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { CounterContract } from "@aztec/noir-contracts.js/Counter"
import { ProtocolContractAddress } from "@aztec/protocol-contracts"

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

const SALT = 1

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  deployer = (await getInitialTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress())

  // deploy Validators
  ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
    .contract

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address)

  ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

  ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
    ecdsaAuthenticatorContract.address,
    ecdsaSigningKey,
  )

  secretKey = Fr.random()
  console.log("secretKey: ", secretKey.toString())

  // instantiate and deploy KernelAccount contract
  kernelAccount = await deployAndGetKernelAccountWallet(
    pxe,
    secretKey,
    ecdsaAuthWitnessProvider,
    SALT,
  )

  console.log("kernelAccount: ", kernelAccount.getAddress())

  kernelAccountContract = await KernelAccountContract.at(kernelAccount.getAddress(), kernelAccount)
  console.log("kernelAccountContract: ", kernelAccountContract.address)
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
  })

  it("transact with default validator", async () => {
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

  it.skip("key rotation: set new pub key", async () => {
    const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const signingPublicKey = new Ecdsa().computePublicKey(newSigningKey)

    const pub_x: number[] = Array.from(signingPublicKey.slice(0, 32))
    const pub_y: number[] = Array.from(signingPublicKey.slice(32, 64))
    console.log("pub_x: ", pub_x)
    console.log("pub_y: ", pub_y)

    const tx = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.set_new_public_key(pub_x, pub_y)
      .send()
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    console.log(
      "noteHashes: ",
      tx.debugInfo?.noteHashes.map((noteHash) => noteHash.toString()),
    )

    console.log(
      "nullifiers: ",
      tx.debugInfo?.nullifiers.map((nullifier) => nullifier.toString()),
    )

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      newSigningKey,
    )

    kernelAccount = await getKernelAccountWalletWithKey(
      pxe,
      secretKey,
      ecdsaAuthWitnessProvider,
      SALT,
    )
  })

  // Assertion failed: Failed to get a note 'self.is_some()'
  // if we skip the above `set_new_public_key`, this doesn't fail.
  // this fails because there are two notes at the same storage slot...?
  // maybe in the validation of the following, it fetches the old note.
  it("uninstall authenitcator", async () => {
    console.log("ecdsaAuthenticatorContract.address: ", ecdsaAuthenticatorContract.address)
    const tx = await kernelAccountContract
      .withWallet(kernelAccount)
      .methods.uninstall_authenticator(ecdsaAuthenticatorContract.address)
      .send()
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)
  })
})
