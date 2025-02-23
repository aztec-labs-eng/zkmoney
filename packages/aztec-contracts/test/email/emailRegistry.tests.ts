import { beforeAll, it, describe, expect, beforeEach } from "vitest"
import { EmailRegistryContract } from "../../src/artifacts/index.js"
import { AccountWalletWithSecretKey, AztecAddress, createPXEClient, Fr, PXE } from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"
import { createAccount } from "@aztec/accounts/testing"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  registerEmail,
} from "../../src/email/emailRegistrytest.js"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistrytest.js"
import { createEmailRegistryDeployer, EmailRegistryDeployer } from "../../src/email/emailHelpers.js"
import dotenv from "dotenv"
import { sendEmptyTxs } from "../../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
dotenv.config()

describe("EmailRegistryContract", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let deployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryDeployer: EmailRegistryDeployer
  let emailRegistry: EmailRegistryContract
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  const HOSTED_SERVICE_URL = "https://zklogin.shield-labs.xyz"

  beforeAll(async () => {
    pxe = createPXEClient(SANDBOX_URL)
    deployer = await createAccount(pxe)
    user = await createAccount(pxe)
    //For this test you will have to put in your own JWT.
    jwt = process.env.JWT!
    jwt2 = process.env.JWT2!

    // Move contract deployment and setup here
    publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    emailRegistryDeployer = await createEmailRegistryDeployer(pxe)
    ;({ emailRegistry, emailRegistryAddress } = await emailRegistryDeployer.deployAndInitialize())
    processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    // await advanceBlockBy2(pxe)
    await sendEmptyTxs(deployer!, 4)
  })

  beforeEach(async () => {
    // Empty beforeEach since we moved everything to beforeAll
  })

  //have the same test that fails first.
  it.skip("will fail as the nonce is wrong", async () => {
    // Check that the error message contains "Invalid nonce".
    await expect(
      registerEmail(emailRegistry!, user, processedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/Invalid nonce/i)
  })

  it("use fake email for the email bytes", async () => {
    const myEmail = "goober@gmail.com"
    const myEmailBytes = emailToFixedByteArray(myEmail)

    const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }
    await expect(
      registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/email mismatch/i)
  })

  it("uses a different header and payload", async () => {
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.header_and_payload,
    }

    await expect(
      registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/payload mismatch/i)
  })

  it("uses a different signature", async () => {
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      signature_limbs: processedJwt2.signature_limbs,
    }

    await expect(
      registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/padded_sha256_hash/i)
  })

  it("uses a different nonce", async () => {
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_nonce: processedJwt2.jwt_nonce,
    }

    await expect(
      registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/jwt.nonce mismatch/i)
  })

  it("uses a different iat", async () => {
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_iat: processedJwt2.jwt_iat,
    }

    await expect(
      registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    ).rejects.toThrow()
  })

  it("uses a different payload  ", async () => {
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      payload_json: processedJwt2.payload_json,
    }

    await expect(
      registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/payload mismatch/i)
  })

  it("it works", async () => {
    //this tests that the block number is not before or after 5 blocks of the nonce.
    //in the jwt the nonce is harcoded to 6.

    const block2 = await pxe.getBlockNumber()
    console.log("block2", block2)

    const result = await registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress)
    console.log("result", result)
    expect(result).toBeDefined()
  })

  it("should fail if the email is already registered", async () => {
    const new_account = await createAccount(pxe)
    //check the email in the registry to advance the block

    await expect(
      registerEmail(emailRegistry!, new_account, processedJwt, emailRegistryAddress),
    ).rejects.toThrowError(/Email already exists/i)
  })

  it("changes the email", async () => {
    const email_me = "niallcheetham@gmail.com"
    const emailBytes = emailToFixedByteArray(email_me)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = await poseidon2Hash(emailFields)

    const update = await emailRegistry!
      .withWallet(deployer)
      .methods.change_email(emailHash, processedJwt2)
      .send()
      .wait()

    //check the new email is registered
    //new emailhash
    const new_email = "niallspammy@gmail.com"
    const new_emailBytes = emailToFixedByteArray(new_email)
    const new_emailFields = bytesToFields(new_emailBytes)
    const new_emailHash = await poseidon2Hash(new_emailFields)

    const newAddress = await emailRegistry!
      .withWallet(deployer)
      .methods.get_associated_address(new_emailHash)
      .simulate()
    expect(newAddress.toString()).toBe(deployer.getAddress().toString())
  })

  it("removes the email", async () => {
    const email_me = "niallspammy@gmail.com"
    const emailBytes = emailToFixedByteArray(email_me)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = await poseidon2Hash(emailFields)

    const remove = await emailRegistry!
      .withWallet(deployer)
      .methods.remove_email(emailHash)
      .send()
      .wait()
    expect(remove).toBeDefined()

    //check the email is removed
    await expect(
      emailRegistry!.withWallet(deployer).methods.get_associated_address(emailHash).simulate(),
    ).rejects.toThrow()
  })
})

//TODO:include the tests for removing and changing the email
