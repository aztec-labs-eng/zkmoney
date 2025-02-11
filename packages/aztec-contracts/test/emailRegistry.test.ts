import { beforeAll, it, describe, expect } from "vitest"
import { EmailRegistryContract } from "../src/artifacts/index.js"
import { AccountWalletWithSecretKey, createPXEClient, deriveKeys, Fr, PXE } from "@aztec/aztec.js"
import { SANDBOX_URL } from "./constants.js"
import { createAccount } from "@aztec/accounts/testing"
import {
  addGooglePublicKeyHash,
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  registerEmail,
} from "../src/email/emailRegistrytest.js"
import { PublicKeyRegistry, something, something2 } from "../src/email/PublicKeyRegistrytest.js"
import { pedersenHash } from "../src/email/utilstest.js"
import { advanceBlockBy2, deployRegistry } from "./helper.js"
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

  // //have the same test that fails first.
  // it("will fail as the nonce is wrong", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   // Update block number with two new accounts.
  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   // Check that the error message contains "Invalid nonce".
  //   await expect(
  //     registerEmail(emailRegistry!, user, processedJwt, emailRegistryAddress),
  //   ).rejects.toThrowError(/Invalid nonce/i)
  // })

  // it("should fail if the email is already registered", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   //try to look at the view function to update block number
  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   await registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress)
  //   //check the email in the registry to advance the block
  //   const email_me = "niallspammy@gmail.com"
  //   const emailBytes = emailToFixedByteArray(email_me)
  //   const emailFields = bytesToFields(emailBytes)
  //   const emailHash = await pedersenHash(emailFields)
  //   const address = await emailRegistry!.methods.get_associated_address(emailHash).simulate()

  //   await expect(
  //     registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress),
  //   ).rejects.toThrow()
  // })

  // it("use fake email for the email bytes", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   //try to look at the view function to update block number
  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   const myEmail = "goober@gmail.com"
  //   const myEmailBytes = emailToFixedByteArray(myEmail)

  //   const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }
  //   await expect(
  //     registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
  //   ).rejects.toThrowError(/email mismatch/i)
  // })

  // it("uses a different header and payload", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
  //   const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   const updatedProcessedJwt = {
  //     ...processedJwt,
  //     header_and_payload: processedJwt2.header_and_payload,
  //   }

  //   await expect(
  //     registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
  //   ).rejects.toThrowError(/payload mismatch/i)
  // })

  // it("uses a different signature", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
  //   const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   const updatedProcessedJwt = {
  //     ...processedJwt,
  //     signature_limbs: processedJwt2.signature_limbs,
  //   }

  //   await expect(
  //     registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
  //   ).rejects.toThrowError(/padded_sha256_hash/i)
  // })

  // it("uses a different nonce", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
  //   const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
  //   const updatedProcessedJwt = {
  //     ...processedJwt,
  //     jwt_nonce: processedJwt2.jwt_nonce,
  //   }

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   await expect(
  //     registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
  //   ).rejects.toThrowError(/jwt.nonce mismatch/i)
  // })

  // it("uses a different iat", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
  //   const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   const updatedProcessedJwt = {
  //     ...processedJwt,
  //     jwt_iat: processedJwt2.jwt_iat,
  //   }

  //   await expect(
  //     await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
  //   ).rejects.toThrow()
  // })

  // it("uses a different payload  ", async () => {
  //   const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
  //   const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
  //   const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
  //   const processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

  //   const googlePublicKeyHash = await processedJwt.public_key_hash
  //   await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

  //   await createAccount(pxe)
  //   await createAccount(pxe)

  //   const updatedProcessedJwt = {
  //     ...processedJwt,
  //     payload_json: processedJwt2.payload_json,
  //   }

  //   await expect(
  //     await registerEmail(emailRegistry!, deployer, updatedProcessedJwt, emailRegistryAddress),
  //   ).rejects.toThrowError(/payload mismatch/i)
  // })

  it("it works", async () => {
    //this tests that the block number is not before or after 5 blocks of the nonce.
    //in the jwt the nonce is harcoded to 6.

    const publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)

    const { emailRegistry, emailRegistryAddress, nonce } = await deployRegistry(pxe, deployer)
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

    const googlePublicKeyHash = await processedJwt.public_key_hash
    await addGooglePublicKeyHash(emailRegistry!, deployer, googlePublicKeyHash)

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    // await advanceBlockBy2(pxe)
    await createAccount(pxe)
    await createAccount(pxe)

    const block2 = await pxe.getBlockNumber()
    console.log("block2", block2)

    const result = await registerEmail(emailRegistry!, deployer, processedJwt, emailRegistryAddress)
    console.log("result", result)
    expect(result).toBeDefined()
  })

  it.skip("something", async () => {
    await something2()
  })
})
