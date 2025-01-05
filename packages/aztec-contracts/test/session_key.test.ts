import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  GrumpkinScalar,
  AztecAddress,
} from "@aztec/aztec.js"
import { Ecdsa } from "@aztec/circuits.js/barretenberg"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { CounterContract } from "@aztec/noir-contracts.js"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import { EcdsaKAuthenticator } from "../src/kernel/authenticators/EcdsaKAuthenticator.js"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js"
import { EcdsaK256ModuleContract } from "../src/artifacts/EcdsaK256Module.js"
import { deployAndGetKernelAccountWallet } from "../src/kernel/index.js"
import { KernelAccountContract } from "../src/artifacts/KernelAccount.js"
import { SessionKeyModuleContract } from "../src/artifacts/SessionKeyModule.js"
import {
  SessionKey,
  SessionKeyAuthenticator,
} from "../src/kernel/authenticators/SessionKeyAuthenticator.js"

// pnpm test test/session.test.ts

let pxe: PXE
let deployer: AccountWalletWithSecretKey
let kernelAccount: KernelAccountWalletWithKey
let kernelAccountContract: KernelAccountContract

let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let sessionKeyAuthenticatorContract: SessionKeyModuleContract
let ecdsaAuthWitnessProvider: EcdsaKAuthenticator
let sessionKeyAuthWitnessProvider: SessionKeyAuthenticator

let secretKey: Fr
let ecdsaSigningKey: Buffer
let sessionKeySigningKey: GrumpkinScalar

let counter: CounterContract

const SALT = 1

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  deployer = (await getInitialTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress())

  // deploy validators
  ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
    .contract

  sessionKeyAuthenticatorContract = (await SessionKeyModuleContract.deploy(deployer).send().wait())
    .contract

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
  console.log("sessionKeyAuthenticator: ", sessionKeyAuthenticatorContract.address.toString())

  ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  sessionKeySigningKey = GrumpkinScalar.random()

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

  // Counter Contract
  counter = (await CounterContract.deploy(deployer, 0, kernelAccount.getAddress()).send().wait())
    .contract

  console.log("counter: ", counter.address)

  const sessionKey: SessionKey = {
    target: counter.address,
    key: sessionKeySigningKey,
    selector: counter.methods
      .increment(AztecAddress.ZERO, AztecAddress.ZERO)
      .request()
      .selector.toField(),
  }

  sessionKeyAuthWitnessProvider = new SessionKeyAuthenticator(
    sessionKeyAuthenticatorContract.address,
    sessionKey,
  )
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

  it("transact with session key authenticator", async () => {
    const countBefore = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()

    console.log("countBefore: ", countBefore)

    await kernelAccount.switchAuthenticator(sessionKeyAuthWitnessProvider)

    console.log("switched to session key authenticator")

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
})
