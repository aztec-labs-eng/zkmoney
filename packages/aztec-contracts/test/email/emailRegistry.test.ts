import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { EmailRegistryContract } from "../../src/artifacts/index.js"
import { AccountWalletWithSecretKey, AztecAddress, createPXEClient, Fr, PXE } from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
} from "../../src/email/utils.js"
import { PublicKeyRegistry, EmailRegistryService } from "../../src/email"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey.js"

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

// pnpm test test/email/emailRegistry.test.ts

describe("EmailRegistryContract", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let jwt: string
  let jwt2: string
  let jwt3: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let processedJwt3: any
  let preEmailHash1: bigint
  let preEmailHash2: bigint
  let preEmailHash3: bigint
  let subHash: bigint
  let subHash2: bigint
  let subHash3: bigint
  let deployedAccount: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint
  let calculatedSubHash3: string
  let subHashBigInt3: bigint
  let wallets: AccountWalletWithSecretKey[]

  beforeAll(async () => {
    // JWT to sign
    const now = Math.floor(Date.now() / 1000)
    const jwtPayload1 = {
      iat: now,
      exp: now + 86400,
      azp: "123456789-abc123.apps.googleusercontent.com",
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: GOOGLE_CLIENT_ID,
      email: "johnny@obsidion.xyz",
      name: "Johnny Silverhand",
      family_name: "Silverhand",
      given_name: "Johnny",
      nonce: "42",
    }
    const jwtPayload2 = {
      ...jwtPayload1,
      nonce: "69",
      email: "goober@gmail.com",
      name: "Goober",
      family_name: "Goober",
      given_name: "Goober",
      sub: "123457890",
      aud: GOOGLE_CLIENT_ID,
      iat: now - 1000000,
      exp: now + 86400,
      iss: "https://accounts.googles.com",
      email_verified: true,
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
    }
    const jwtPayload3 = {
      ...jwtPayload1,
      nonce: "69",
      email: "goober@gmail.com",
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
    jwt3 = generateJwt(jwtPayload3, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    pxe = createPXEClient(SANDBOX_URL)
    // registryDeployer = await createAccount(pxe)
    // user = await createAccount(pxe)
    wallets = await getDeployedTestAccountsWallets(pxe)
    registryDeployer = wallets[0]
    console.log("registryDeployer", registryDeployer.getCompleteAddress().address)
    user = wallets[1]
    console.log("user", user)

    // jwt = process.env.JWT!
    // jwt2 = process.env.JWT2!
    // console.log("jwt", jwt)
    // console.log("jwt2", jwt2)

    const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      registryDeployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )
    // await emailRegistryService.initialize()
    // emailRegistryContract = await emailRegistryService.getOrDeployContract()
    // emailRegistryAddress = emailRegistryContract.address
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    // Update Google public keys using the service
    // await emailRegistryService.updateContractJWK_ID(emailRegistryContract)
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2Result = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    const processedJwt3Result = await prepareJwtFromGoogle(jwt3, publicKeyRegistry)
    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash2 = processedJwt2Result.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash
    subHash3 = processedJwt3Result.subHash
    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    // await sendEmptyTxs(registryDeployer!, pxe, 4)

    deployedAccount = wallets[2]
    deployedAddress = deployedAccount.getAddress()

    calculatedSubHash = subHash.toString()
    subHashBigInt = BigInt(subHash)
    calculatedSubHash2 = subHash2.toString()
    subHashBigInt2 = BigInt(subHash2)
    calculatedSubHash3 = subHash3.toString()
    subHashBigInt3 = BigInt(subHash3)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it.skip("use fake email for the email bytes", async () => {
    const myEmail = "goober@gmail.com"
    const myEmailBytes = emailToFixedByteArray(myEmail)

    const updatedProcessedJwt = { ...processedJwt, email_bytes: myEmailBytes }
    await expect(
      emailRegistryService.registerEmail(user, updatedProcessedJwt, preEmailHash1, subHash),
    ).rejects.toThrowError(/email mismatch/i)
  })

  it.skip("uses a different header and payload", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      header_and_payload: processedJwt2.header_and_payload,
    }

    await expect(
      emailRegistryService.registerEmail(
        registryDeployer,
        updatedProcessedJwt,
        preEmailHash1,
        subHash,
      ),
    ).rejects.toThrow()
  })

  it.skip("uses a different signature", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      signature_limbs: processedJwt2.signature_limbs,
    }

    await expect(
      emailRegistryService.registerEmail(
        registryDeployer,
        updatedProcessedJwt,
        preEmailHash1,
        subHash,
      ),
    ).rejects.toThrowError(/padded_sha256_hash/i)
  })

  it.skip("uses a different nonce", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_nonce: processedJwt2.jwt_nonce,
    }

    await expect(
      emailRegistryService.registerEmail(
        registryDeployer,
        updatedProcessedJwt,
        preEmailHash1,
        subHash,
      ),
    ).rejects.toThrowError(/jwt.nonce mismatch/i)
  })

  it.skip("uses a different iat", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      jwt_iat: processedJwt2.jwt_iat,
    }

    await expect(
      emailRegistryService.registerEmail(
        registryDeployer,
        updatedProcessedJwt,
        preEmailHash1,
        subHash,
      ),
    ).rejects.toThrow()
  })

  it.skip("uses a different payload", async () => {
    const updatedProcessedJwt = {
      ...processedJwt,
      payload_json: processedJwt2.payload_json,
    }

    await expect(
      emailRegistryService.registerEmail(
        registryDeployer,
        updatedProcessedJwt,
        preEmailHash1,
        subHash,
      ),
    ).rejects.toThrow()
  })

  it("it works", async () => {
    const block2 = await pxe.getBlockNumber()
    console.log("block2", block2)

    const result = await emailRegistryService.registerEmail(
      deployedAccount,
      processedJwt,
      preEmailHash1,
      subHash,
    )
    console.log("result", result)
    expect(result).toBeDefined()

    // Check the email is registered - using consistent hash calculation
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)

    // Calculate final hash using the same subHashBigInt
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash), preEmailHash])

    const address = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())
  })

  it.skip("should fail if the email is already registered", async () => {
    const new_account = wallets[2]
    //check the email in the registry to advance the block

    await expect(
      emailRegistryService.registerEmail(new_account, processedJwt, preEmailHash1, subHash),
    ).rejects.toThrowError(/Email already exists/i)
  })

  it("changes the email", async () => {
    // First calculate the old email hash correctly using the same subHash we used for registration
    const emailBytes = processedJwt.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    const emailHash = poseidon2Hash([subHashBigInt, preEmailHash])

    console.log("Sending empty transactions...")
    // await sendEmptyTxs(deployedAccount, pxe, 1)

    // Verify the old email is registered to the correct address
    const oldAddress = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(emailHash)
      .simulate()
    console.log("Old address from contract:", oldAddress.toString())
    expect(oldAddress.toString()).toBe(deployedAddress.toString())

    // Change the email
    console.log("Changing email...")

    const change = await emailRegistryContract
      .withWallet(deployedAccount)
      .methods.change_email(emailHash, processedJwt3)
      .send()
      .wait()

    console.log("Email changed successfully")
    // await sendEmptyTxs(deployedAccount, pxe, 1)

    // Verify the new email is registered to the correct address
    const newEmailFields = bytesToFields(processedJwt3.email_bytes)
    const newPreEmailHash = poseidon2Hash(newEmailFields)

    const newEmailHash = poseidon2Hash([subHashBigInt, newPreEmailHash])

    const newAddress = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(newEmailHash)
      .simulate()
    console.log("New Address: ", newAddress.toString())
    expect(newAddress.toString()).toBe(deployedAddress.toString())
  })

  it("removes the email", async () => {
    // Use consistent hash calculation for the email that was changed in the previous test
    const emailFields = bytesToFields(processedJwt3.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)

    // Important: We need to use the SAME subHash as the original email
    const emailHash = poseidon2Hash([subHashBigInt, preEmailHash])

    // Verify the email is registered to the correct address before removing
    const address = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(emailHash)
      .simulate()
    console.log("Address from contract:", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())

    console.log("Removing email...")
    const remove = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.remove_email(emailHash)
      .send()
      .wait()

    console.log("Email removed successfully")

    // Check the email is removed
    await expect(
      emailRegistryContract!
        .withWallet(deployedAccount)
        .methods.get_associated_address(emailHash)
        .simulate(),
    ).rejects.toThrow()
  })

  it("it works 2", async () => {
    const block2 = await pxe.getBlockNumber()
    console.log("block2", block2)

    const result = await emailRegistryService.registerEmail(
      deployedAccount,
      processedJwt,
      preEmailHash1,
      subHash,
    )
    console.log("result", result)
    expect(result).toBeDefined()

    // Check the email is registered - using consistent hash calculation
    const emailFields = bytesToFields(processedJwt.email_bytes)
    const preEmailHash = poseidon2Hash(emailFields)

    // Calculate final hash using the same subHashBigInt
    const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash), preEmailHash])

    const address = await emailRegistryContract!
      .withWallet(deployedAccount)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())
  })

  it("new account can remove the email with proof", async () => {
    const new_account = wallets[2]
    //check the email in the registry to advance the block

     // Check the email is registered - using consistent hash calculation
     const emailFields = bytesToFields(processedJwt.email_bytes)
     const preEmailHash = poseidon2Hash(emailFields)
 
     // Calculate final hash using the same subHashBigInt
     const finalEmailHash = poseidon2Hash([BigInt(calculatedSubHash), preEmailHash])

    //check first if the email is registered
    const address = await emailRegistryContract!
      .withWallet(new_account)
      .methods.get_associated_address(finalEmailHash)
      .simulate()
    console.log("address", address.toString())
    expect(address.toString()).toBe(deployedAddress.toString())

    const remove = await emailRegistryService.removeEmailWithProof(new_account, processedJwt)
    await remove.txPromise

    //check the email is removed
    await expect(
      emailRegistryContract!
        .withWallet(new_account)
        .methods.get_associated_address(finalEmailHash)
        .simulate(),
    ).rejects.toThrow()
    console.log("email removed successfully")

    console.log("Email removed successfully")
  })

  // Add tests to verify Google public key management
  it("has valid Google public keys", async () => {
    // Get the current Google public keys
    const hashFields = await emailRegistryService.fetchGooglePublicKeys()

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
