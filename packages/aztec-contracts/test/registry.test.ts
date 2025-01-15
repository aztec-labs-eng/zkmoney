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
import { EmailRegistryContract, EmailRegistryContractArtifact } from "src/artifacts/EmailRegistry"
import { before } from "node:test"
import { Poseidon2 } from "@zkpassport/poseidon2"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { Fieldable } from "@aztec/foundation/serialize"

describe("EmailRegistry", () => {
  let pxe: PXE
  let aztecNode: AztecNode
  let adminWallet: AccountWallet
  let adminAddress: AztecAddress
  let userWallet: AccountWallet
  let userAddress: AztecAddress
  let emailRegistry: EmailRegistryContract
  let adminEmailRegistry: EmailRegistryContract
  let userEmailRegistry: EmailRegistryContract

  beforeAll(async () => {
    ;({ pxe, aztecNode } = await setupSandbox())

    const { wallet: adminWallet, secretKey: adminSecretKey } = await createSchnorrAccount(pxe)
    adminAddress = adminWallet.getAddress()
    const { wallet: userWallet, secretKey: userSecretKey } = await createSchnorrAccount(pxe)
    userAddress = userWallet.getAddress()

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
  })

  it("adds email to the registry", async () => {
    // Hash the email and send to the contract
    const email = "gamer@gmail.com"
    const emailField: Fieldable[] = Array.from(Buffer.from(email))
    const emailHash = poseidon2Hash(emailField) as FieldLike
    // const emailHash = await hashEmail(email)

    //see what happens when it hasnt been added
    const empty = await userEmailRegistry.methods.empty_test(emailHash).simulate()
    console.log("empty", empty)

    // Add the hashed email to the registry
    await userEmailRegistry.methods.add_email(emailHash, userAddress).send().wait()

    console.log("Email added to the registry successfully!")

    //check the email is in the registry
    console.log("user address", userAddress)
    const associatedAddress = await userEmailRegistry.methods
      .get_associated_address(emailHash)
      .simulate()

    const associatedAddressasAA = associatedAddress as AztecAddress
    console.log("transformed adress", associatedAddressasAA)

    expect(associatedAddressasAA.toString()).to.be.equal(userAddress.toString())
  })

  it("gets the address for the email", async () => {
    const email = "gamer@gmail.com"
    const emailField: Fieldable[] = Array.from(Buffer.from(email))
    const emailHash = poseidon2Hash(emailField) as FieldLike

    const associatedAddress = await userEmailRegistry.methods
      .get_associated_address(emailHash)
      .simulate()

    const associatedAddressasAA = associatedAddress as AztecAddress
    console.log("transformed adress", associatedAddressasAA)

    expect(associatedAddressasAA.toString()).to.be.equal(userAddress.toString())
  })

  //proper failure modes for it.
  //get the zkPassport hash working properly.
})

// async function hashEmail(email: string): Promise<bigint> {
//   // Convert the email string to a numeric format
//   const emailBuffer = Buffer.from(email, "utf8")
//   const emailBigInt = BigInt("0x" + emailBuffer.toString("hex"))

//   // Initialize Poseidon2 parameters and finite field
//   const prime = BigInt(
//     "21888242871839275222246405745257275088548364400416034343698204186575808495617",
//   )
//   const field = new F1Field(prime)

//   const params = getPoseidon2Params(
//     3, // t parameter (e.g., for 2 inputs + 1 constant)
//     5, // d parameter
//     6, // rounds_f
//     60, // rounds_p
//     [BigInt(1), BigInt(2)], // Example internal diagonal matrix
//     [
//       [BigInt(1), BigInt(2)],
//       [BigInt(3), BigInt(4)],
//     ], // Example internal matrix
//     [[BigInt(1)], [BigInt(2)]], // Example round constants
//   )

//   const poseidon = new Poseidon2(params, field)

//   // Hash the email using Poseidon
//   const hashedValue = poseidon.permute([emailBigInt])

//   // Return the resulting hash
//   return hashedValue[0]
// }
