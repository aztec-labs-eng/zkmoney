import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  AccountWallet,
  AztecNode,
  AztecAddress,
  Contract,
  deriveKeys,
  PublicKeys,
  FeeJuicePaymentMethodWithClaim,
  createLogger,
  PrivateFeePaymentMethod,
  FeeJuicePaymentMethod,
  SendMethodOptions,
  SentTx,
  FieldLike,
} from "@aztec/aztec.js"
import { getL1ContractAddresses } from "node_modules/@aztec/aztec.js/dest/utils/l1_contracts.js"

import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import { EcdsaKAuthenticator } from "../src/kernel/authenticators/EcdsaKAuthenticator.js"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js"
import { EcdsaK256ModuleContract } from "../src/artifacts/EcdsaK256Module.js"
import { setupSandbox, createAccount, createSchnorrAccount } from "./helper.js"
import { FunctionType } from "@aztec/foundation/abi"
import {
  EmailRegistryContract,
  EmailRegistryContractArtifact,
} from "../src/artifacts/EmailRegistry.js"
import { before } from "node:test"
// import { permute, hashToField } from "@zkpassport/poseidon2/bn254"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { Fieldable } from "@aztec/foundation/serialize"
// import { hashToField } from "@zkpassport/poseidon2/bn254"

describe("EmailRegistry", () => {
  let pxe: PXE
  let aztecNode: AztecNode
  let adminWallet: AccountWallet
  let adminAddress: AztecAddress
  let userWallet: AccountWallet
  let userAddress: AztecAddress
  let user2Wallet: AccountWallet
  let user2Address: AztecAddress
  let emailRegistry: EmailRegistryContract
  let adminEmailRegistry: EmailRegistryContract
  let userEmailRegistry: EmailRegistryContract
  let user2EmailRegistry: EmailRegistryContract

  beforeAll(async () => {
    ;({ pxe, aztecNode } = await setupSandbox())

    const { wallet: adminWallet, secretKey: adminSecretKey } = await createSchnorrAccount(pxe)
    adminAddress = adminWallet.getAddress()
    const { wallet: userWallet, secretKey: userSecretKey } = await createSchnorrAccount(pxe)
    userAddress = userWallet.getAddress()
    const { wallet: user2Wallet, secretKey: user2SecretKey } = await createSchnorrAccount(pxe)
    user2Address = user2Wallet.getAddress()

    //deploy the email registry
    let emailRegistrySecretKey = Fr.random()
    let emailRegistryPublicKeys = deriveKeys(emailRegistrySecretKey).publicKeys
    const emailRegistryDeployment = EmailRegistryContract.deployWithPublicKeys(
      emailRegistryPublicKeys,
      adminWallet,
      adminAddress,
    )
    emailRegistry = await emailRegistryDeployment.send().deployed()
    console.log("deployed email registry")

    //instance for admin
    adminEmailRegistry = await EmailRegistryContract.at(emailRegistry.address, adminWallet)

    //instance for user
    userEmailRegistry = await EmailRegistryContract.at(emailRegistry.address, userWallet)

    //instance for user2
    user2EmailRegistry = await EmailRegistryContract.at(emailRegistry.address, user2Wallet)
  })

  // it("adds email to the registry", async () => {
  //   const email = "gamer@gmail.com"
  //   const emailHash = hashEmail(email)

  //   // see what happens when it hasn't been added
  //   const empty = await userEmailRegistry.methods.empty_test(emailHash).simulate()
  //   console.log("empty", empty)

  //   // Add the hashed email to the registry
  //   await userEmailRegistry.methods.add_email(emailHash).send().wait()

  //   console.log("Email added to the registry successfully!")

  //   // check the email is in the registry
  //   const associatedAddress = await userEmailRegistry.methods
  //     .get_associated_address(emailHash)
  //     .simulate()

  //   const associatedAddressasAA = associatedAddress as AztecAddress
  //   console.log("transformed address", associatedAddressasAA)

  //   expect(associatedAddressasAA.toString()).to.be.equal(userAddress.toString())
  // })

  it("adds email with aztec, pass", async () => {
    const email = "gamergoober@gmail.com"
    const emailField: Fieldable[] = Array.from(Buffer.from(email))
    const emailHash = poseidon2Hash(emailField) as FieldLike
    // const emailHash = await hashEmail(email)

    //see what happens when it hasnt been added
    const empty = await user2EmailRegistry.methods.empty_test(emailHash).simulate()

    // Add the hashed email to the registry
    await userEmailRegistry.methods.add_email(emailHash).send().wait()

    console.log("Email added to the registry successfully!")

    //check the email is in the registry
    console.log("user address", userAddress)
    const associatedAddress = await userEmailRegistry.methods
      .get_associated_address(emailHash)
      .simulate()

    const associatedAddressasAA = associatedAddress as AztecAddress

    expect(associatedAddressasAA.toString()).to.be.equal(userAddress.toString())
  })

  it("gets the address for the email, pass", async () => {
    const email = "gamergoober@gmail.com"
    const emailField: Fieldable[] = Array.from(Buffer.from(email))

    // const emailHash = hashEmail(email)
    const emailHash = poseidon2Hash(emailField) as FieldLike

    const associatedAddress = await userEmailRegistry.methods
      .get_associated_address(emailHash)
      .simulate()

    const associatedAddressasAA = associatedAddress as AztecAddress
    console.log("transformed address", associatedAddressasAA)

    expect(associatedAddressasAA.toString()).to.be.equal(userAddress.toString())
  })

  it("different email, same address, pass", async () => {
    //this means you can add multiple emails per one address

    const email = "gamer@gmail.com"
    const emailField: Fieldable[] = Array.from(Buffer.from(email))
    const emailHash = poseidon2Hash(emailField) as FieldLike
    // const emailHash = await hashEmail(email)

    // Add the hashed email to the registry
    await userEmailRegistry.methods.add_email(emailHash).send().wait()

    const associatedAddress = await userEmailRegistry.methods
      .get_associated_address(emailHash)
      .simulate()

    const associatedAddressasAA = associatedAddress as AztecAddress

    expect(associatedAddressasAA.toString()).to.be.equal(userAddress.toString())

    //expect to reject
    // expect(add_existing).to.Throw
  })

  it("same email, different address", async () => {
    const email = "gamer@gmail.com"
    const emailField: Fieldable[] = Array.from(Buffer.from(email))
    const emailHash = poseidon2Hash(emailField) as FieldLike

    await expect(user2EmailRegistry.methods.add_email(emailHash).send().wait()).rejects.toThrow()
  })
})

// function hashEmail(email: string): bigint {
//   // Convert email to array of bigints
//   const emailBytes = Array.from(Buffer.from(email))
//   const emailBigInts = emailBytes.map((byte) => BigInt(byte))

//   // Use the built-in hashToField function for BN254
//   return hashToField(emailBigInts)
// }
