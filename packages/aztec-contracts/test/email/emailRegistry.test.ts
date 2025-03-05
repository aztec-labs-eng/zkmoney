import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { EmailRegistryContract } from "../../src/artifacts/index.js"
import { AccountWalletWithSecretKey, AztecAddress, createPXEClient, Fr, PXE } from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"
import { createAccount } from "@aztec/accounts/testing"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  registerEmail,
  JwtInput,
  getSubHashFromBackend,
  sendSubHashToBackend,
  changeEmail,
} from "../../src/email/emailRegistrytest.js"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistrytest.js"
import { EmailRegistryService } from "../../../backend/src/services/EmailRegistryService"
import { fetchGooglePublicKeys } from "../../../backend/src/utils/helpers"
import dotenv from "dotenv"
import { sendEmptyTxs } from "../../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { decodeJwt } from "../../src/email/utilstest.js"
import {
  setupFetchInterceptor,
  updateInterceptorConfig,
  restoreFetch,
} from "../utils/customizableFetchInterceptor"
import path from "path"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
dotenv.config()

describe("EmailRegistryContract", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let subHash = ""
  let subHash2 = ""
  let deployedAccount: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint

  beforeAll(async () => {
    // JWT to sign
    const jwtPayload1 = {
      iat: 1740588000,
      nbf: 1740587700,
      exp: 2056677414,
      azp: "123456789-abc123.apps.googleusercontent.com",
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: "1034085538051-hlu3dd6l0gguos52pjjkns2h0rjothqi.apps.googleusercontent.com",
      email: "johnny@obsidion.xyz",
      name: "Johnny Silverhand",
      family_name: "Silverhand",
      given_name: "Johnny",
      nonce: "42",
    }
    const jwtPayload2 = {
      ...jwtPayload1,
      nonce: "69",
    }

    // Load keypairs and JWKS
    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    const keyPairs = loadKeyPairs(keyFilePath)
    const jwks = generateJwks(keyPairs)
    // Use the first key pair for signing
    const signingKeyPair = keyPairs[0]
    // Generate JWT tokens
    jwt = generateJwt(jwtPayload1, signingKeyPair)
    jwt2 = generateJwt(jwtPayload2, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    pxe = createPXEClient(SANDBOX_URL)
    registryDeployer = await createAccount(pxe)
    user = await createAccount(pxe)

    // jwt = process.env.JWT!
    // jwt2 = process.env.JWT2!
    // console.log("jwt", jwt)
    // console.log("jwt2", jwt2)

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService()
    await emailRegistryService.initialize()
    emailRegistryContract = await emailRegistryService.getOrDeployContract()
    emailRegistryAddress = emailRegistryContract.address

    // Update Google public keys using the service
    await emailRegistryService.updateContractJWK_ID(emailRegistryContract)

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2Result = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    subHash = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    await sendEmptyTxs(registryDeployer!, 4)

    deployedAccount = await createAccount(pxe)
    deployedAddress = deployedAccount.getAddress()

    calculatedSubHash = subHash
    subHashBigInt = BigInt(subHash)
    calculatedSubHash2 = subHash2
    subHashBigInt2 = BigInt(subHash2)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  //have the same test that fails first.
  it.skip("will fail as the nonce is wrong", async () => {
    // Check that the error message contains "Invalid nonce".
    await expect(
      registerEmail(emailRegistryContract!, user, processedJwt, subHash, emailRegistryAddress),
    ).rejects.toThrowError(/Invalid nonce/i)
  })

  it.skip("use fake email for the email bytes", async () => {
    const myEmail = "goober@gmail.com"
    const myEmailBytes = emailToFixedByteArray(myEmail)

    const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }
    await expect(
      registerEmail(
        emailRegistryContract!,
        registryDeployer,
        updatedProcessedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrowError(/email mismatch/i)
  })

  it.skip("uses a different header and payload", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.input.header_and_payload,
    }

    await expect(
      registerEmail(
        emailRegistryContract!,
        registryDeployer,
        updatedProcessedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrowError(/payload mismatch/i)
  })

  it.skip("uses a different signature", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      signature_limbs: processedJwt2.input.signature_limbs,
    }

    await expect(
      registerEmail(
        emailRegistryContract!,
        registryDeployer,
        updatedProcessedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrowError(/padded_sha256_hash/i)
  })

  it.skip("uses a different nonce", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_nonce: processedJwt2.input.jwt_nonce,
    }

    await expect(
      registerEmail(
        emailRegistryContract!,
        registryDeployer,
        updatedProcessedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrowError(/jwt.nonce mismatch/i)
  })

  it.skip("uses a different iat", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_iat: processedJwt2.input.jwt_iat,
    }

    await expect(
      registerEmail(
        emailRegistryContract!,
        registryDeployer,
        updatedProcessedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrow()
  })

  it.skip("uses a different payload  ", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      payload_json: processedJwt2.input.payload_json,
    }

    await expect(
      registerEmail(
        emailRegistryContract!,
        registryDeployer,
        updatedProcessedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrowError(/payload mismatch/i)
  })

  it("it works", async () => {
    const block2 = await pxe.getBlockNumber()
    console.log("block2", block2)

    const result = await registerEmail(
      emailRegistryContract!,
      deployedAccount,
      processedJwt,
      calculatedSubHash,
      emailRegistryAddress,
    )
    console.log("result", result)
    expect(result).toBeDefined()

    // Check the email is registered - using consistent hash calculation
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = await poseidon2Hash(emailFields)
    console.log("pre_email_hash (TypeScript):", "0x" + preEmailHash.toString(16))

    // Debug log both subHash values
    console.log("calculatedSubHash:", calculatedSubHash)
    console.log("calculatedSubHash (hex):", "0x" + BigInt(calculatedSubHash).toString(16))
    console.log("subHash:", subHash)
    console.log("subHash (hex):", "0x" + BigInt(subHash).toString(16))

    // Use the directly calculated subHash
    console.log("sub_hash (TypeScript):", calculatedSubHash)

    // Calculate final hash using the same subHashBigInt
    const finalEmailHash = await poseidon2Hash([BigInt(calculatedSubHash), preEmailHash])
    console.log("email_hash (TypeScript):", "0x" + finalEmailHash.toString(16))

    const address = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())
  })

  it("should fail if the email is already registered", async () => {
    const new_account = await createAccount(pxe)
    //check the email in the registry to advance the block

    await expect(
      registerEmail(
        emailRegistryContract!,
        new_account,
        processedJwt,
        subHash,
        emailRegistryAddress,
      ),
    ).rejects.toThrowError(/Email already exists/i)
  })

  it("changes the email", async () => {
    // First calculate the old email hash correctly using the same subHash we used for registration
    const emailBytes = processedJwt.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = await poseidon2Hash(emailFields)
    const emailHash = await poseidon2Hash([BigInt(calculatedSubHash), preEmailHash])

    console.log("Sending empty transactions...")
    await sendEmptyTxs(deployedAccount, 1)

    //change the email
    const change = await emailRegistryContract
      .withWallet(deployedAccount)
      .methods.change_email(emailHash, processedJwt2)
      .send()

    await sendEmptyTxs(deployedAccount, 1)

    // Verify the new email is registered to the correct address
    const newEmailFields = bytesToFields(processedJwt2.email_bytes)
    const newPreEmailHash = await poseidon2Hash(newEmailFields)
    const finalEmailHash = await poseidon2Hash([BigInt(calculatedSubHash2), newPreEmailHash])

    const newAddress = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("New Address: ", newAddress.toString())
    expect(newAddress.toString()).toBe(deployedAccount.getAddress().toString())
  })

  it("removes the email", async () => {
    // Use consistent hash calculation
    const emailFields = bytesToFields(processedJwt2.email_bytes)
    const preEmailHash = await poseidon2Hash(emailFields)
    const finalEmailHash = await poseidon2Hash([BigInt(calculatedSubHash2), preEmailHash])

    const remove = await emailRegistryContract!
      .withWallet(deployedAccount) // Changed to deployedAccount since it owns the email
      .methods.remove_email(finalEmailHash)
      .send()
      .wait()
    expect(remove).toBeDefined()

    // Check the email is removed
    await expect(
      emailRegistryContract!
        .withWallet(deployedAccount)
        .methods.get_associated_address(finalEmailHash)
        .simulate(),
    ).rejects.toThrow()
  })

  // Add tests to verify Google public key management
  it("has valid Google public keys", async () => {
    // Get the current Google public keys
    const hashFields = await fetchGooglePublicKeys()

    // Verify each key is valid in the contract
    for (const hash of hashFields) {
      const isValid = await emailRegistryContract!
        .withWallet(registryDeployer)
        .methods.is_valid_jwk(hash)
        .simulate()
      expect(isValid).toBe(true)
    }
  })
})

//TODO:include the tests for removing and changing the email
