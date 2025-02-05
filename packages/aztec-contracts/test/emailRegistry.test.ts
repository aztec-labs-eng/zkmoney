import { beforeAll, it, describe, expect } from "vitest"
import { EmailRegistryContract } from "../src/artifacts/index.js"
import { AccountWalletWithSecretKey, createPXEClient, deriveKeys, Fr, PXE } from "@aztec/aztec.js"
import { SANDBOX_URL } from "./constants.js"
import { createAccount } from "@aztec/accounts/testing"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  registerEmail,
} from "../src/email/emailRegistry.js"
import { PublicKeyRegistry } from "../src/email/PublicKeyRegistry.js"
import { pedersenHash } from "@aztec/foundation/crypto"
import { deployRegistry } from "./helper.js"
import dotenv from "dotenv"
dotenv.config()

describe("EmailRegistryContract", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let deployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let jwt: string
  let jwt2: string

  const HOSTED_SERVICE_URL = "https://zklogin.shield-labs.xyz"

  beforeAll(async () => {
    pxe = createPXEClient(SANDBOX_URL)
    deployer = await createAccount(pxe)
    user = await createAccount(pxe)
    //For this test you will have to put in your own JWT.
    jwt = process.env.JWT!
    jwt2 = process.env.JWT2!
  })

  //have the same test that fails first.
  it("will fail as the nonce is wrong ", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    await expect(
      registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress),
    ).rejects.toThrow()
  })

  it.skip("should fail if the email is already registered", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    await registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress)
    //check the email in the registry to advance the block
    const email_me = "niallspammy@gmail.com"
    const emailBytes = emailToFixedByteArray(email_me)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = await pedersenHash(emailFields)
    const address = await emailRegistry!.methods.get_associated_address(emailHash).simulate()
    console.log("address", address)

    await expect(
      registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress),
    ).rejects.toThrow()
  })

  it("use fake email for the email bytes", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

    const myEmail = "goober@gmail.com"
    const myEmailBytes = emailToFixedByteArray(myEmail)

    console.log("processedJwt", processedJwt)
    const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }
    // await expect(
    await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress)
    // ).rejects.toThrow()
  })

  it("uses a different header and payload", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.header_and_payload,
    }

    // await expect(
    await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress)
    // ).rejects.toThrow()
  })

  it("uses a different signature", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      signature_limbs: processedJwt2.signature_limbs,
    }

    // await expect(
    await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress)
    // ).rejects.toThrow()
  })

  it("uses a different nonce", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_nonce: processedJwt2.jwt_nonce,
    }

    // await expect(
    await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress)
    // ).rejects.toThrow()
  })

  it("uses a different iat", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_iat: processedJwt2.jwt_iat,
    }

    // await expect(
    await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress)
    // ).rejects.toThrow()
  })

  it("uses a different payload  ", async () => {
    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const updatedProcessedJwt = {
      ...processedJwt,
      payload_json: processedJwt2.payload_json,
    }

    // await expect(
    //   await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
    // ).rejects.toThrow()
    await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress)
  })

  it("it works", async () => {
    //this tests that the block number is not before or after 5 blocks of the nonce.
    //in the jwt the nonce is harcoded to 6.

    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)

    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

    const result = await registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress)
    console.log("result", result)
    expect(result).toBeDefined()
  })
})
