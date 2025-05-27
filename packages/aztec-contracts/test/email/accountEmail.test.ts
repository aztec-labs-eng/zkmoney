//This is a test with a modified kernal account to have the option to add the email during creation of the account.

import { beforeAll, it, describe, expect, beforeEach, afterAll } from "vitest"
import { EcdsaK256ModuleContract, EmailRegistryContract } from "../../src/artifacts/index.js"
import {
  AccountManager,
  AccountWalletWithSecretKey,
  AztecAddress,
  createPXEClient,
  Fr,
  PXE,
  SendMethodOptions,
  AztecNode,
  loadContractArtifact,
  NoirCompiledContract,
  ContractArtifact,
} from "@aztec/aztec.js"
// import { DeployAccountMethod } from "@aztec/aztec.js/account_manager/deploy_account_method"
import { SANDBOX_URL } from "../constants.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { KernelAccountContract } from "../../src/artifacts/KernelAccount.js"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistry.js"
import { ContractService, EmailRegistryService, KernelAccountService } from "../../src/services"
import { bytesToFields } from "../../src/email/index.js"
import { restoreFetch } from "../utils/customizableFetchInterceptor.js"
import { prepareJwtFromGoogle } from "../../src/email/utils.js"
import { loadKeyPairs } from "../utils/jwt.js"
import { generateJwks } from "../utils/jwt.js"
import { generateJwt } from "../utils/jwt.js"
import path from "path"
import { setupFetchInterceptor } from "../utils/customizableFetchInterceptor.js"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"
import { EcdsaKAuthenticator, KernelAccountWalletWithKey } from "../../src/kernel/index.js"
import dotenv from "dotenv"
import { EmailParams } from "../../src/utils/types.js"
import { getSponsoredFPCAddress } from "../../src/fee/sponsored_fpc.js"
import { createAztecNode } from "../helper.js"
import { sendEmptyTxs } from "../../src/utils/index.js"
dotenv.config()

//there is new version of this test coming

describe("deploy email in account constructor", () => {
  let pxe: PXE
  let node: AztecNode
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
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
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint
  let calculatedSubHash3: string
  let subHashBigInt3: bigint
  let zeroJWT: any
  let ecdsaSigningKey: Buffer
  let secretKey: Fr
  let accountManager: AccountManager
  const SALT = Fr.random()
  let registryDeployer: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let deployer: AccountWalletWithSecretKey
  let deployedAccount: AccountWalletWithSecretKey
  let preEmailHash: bigint
  let wallets: AccountWalletWithSecretKey[]
  let paymentMethod: SponsoredFeePaymentMethod
  let emailHash1: bigint
  let options: SendMethodOptions | undefined = undefined
  let emailParams: EmailParams
  let kernelAccount: KernelAccountWalletWithKey
  let kernelAccountContract: KernelAccountContract
  let kernelAccount2: KernelAccountWalletWithKey
  let kernelAccountContract2: KernelAccountContract
  let contractService: ContractService
  let kernelAccountService: KernelAccountService
  let artifact: ContractArtifact

  const GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
  const BACKEND_URL = "http://localhost:5010/email"
  console.log("GOOGLE_CLIENT_ID", GOOGLE_CLIENT_ID)
  console.log("BACKEND_URL", BACKEND_URL)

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
    node = await createAztecNode(SANDBOX_URL)
    contractService = ContractService.getInstance(node, pxe, "sandbox")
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
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    // Update Google public keys using the service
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

    await sendEmptyTxs(registryDeployer!, pxe, 1)

    deployedAccount = wallets[2]
    deployedAddress = deployedAccount.getAddress()

    calculatedSubHash = subHash.toString()
    subHashBigInt = BigInt(subHash)
    calculatedSubHash2 = subHash2.toString()
    subHashBigInt2 = BigInt(subHash2)
    calculatedSubHash3 = subHash3.toString()
    subHashBigInt3 = BigInt(subHash3)

    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    ///lazy load artifact
    let preartifact = await import(
      "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
    )
    artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)

    deployer = (await getDeployedTestAccountsWallets(pxe))[0]

    kernelAccountService = new KernelAccountService(pxe, node, deployer)

    ecdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(deployer, artifact).send().wait()
    ).contract

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it.skip("should deploy the account without email", async () => {
    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    secretKey = Fr.random()
    const SALT = Fr.random()

    // instantiate and deploy KernelAccount contract
    const {
      kernelAccount: kernelAccountWallet,
      txHash,
      txPromise,
    } = await kernelAccountService.createKernelAccountWallet(secretKey, ecdsaAuthWitnessProvider, {
      salt: SALT,
      feeOps: { fpcAddress: await getSponsoredFPCAddress() },
    })
    await txHash
    await txPromise
    kernelAccount = kernelAccountWallet

    kernelAccountContract = await KernelAccountContract.at(
      kernelAccount.getAddress(),
      kernelAccount,
    )
    console.log("kernelAccountContract: ", kernelAccountContract.address.toString())
    expect(kernelAccountContract).toBeDefined()
    console.log("=== Account Deployment Without Email Completed ===\n")
  })

  it("should deploy the account and register the email in one transaction", async () => {
    let deployer = (await getDeployedTestAccountsWallets(pxe))[0]

    // Deploy authenticator
    let ecdsaAuthenticatorContract2 = (
      await EcdsaK256ModuleContract.deploy(deployer, artifact).send().wait()
    ).contract

    emailParams = {
      emailRegistryAddr: emailRegistryAddress,
      processedJwt: processedJwt,
    }

    // Create authenticator witness provider with email
    let ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    let ecdsaAuthWitnessProviderEmail = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract2.address,
      ecdsaSigningKey,
    )

    let secretKey2 = Fr.random()
    const SALT2 = Fr.random()

    // instantiate and deploy KernelAccount contract with email
    const {
      kernelAccount: kernelAccountWallet,
      txHash,
      txPromise,
    } = await kernelAccountService.createKernelAccountWallet(
      secretKey2,
      ecdsaAuthWitnessProviderEmail,
      {
        emailParams: emailParams,
        salt: SALT2,
        feeOps: { fpcAddress: await getSponsoredFPCAddress() },
      },
    )
    await txHash
    await txPromise
    kernelAccount2 = kernelAccountWallet

    kernelAccountContract2 = await KernelAccountContract.at(
      kernelAccount2.getAddress(),
      kernelAccount2,
    )

    console.log("Deployed account address:", kernelAccount2.getAddress().toString())
    expect(kernelAccount2).toBeDefined()
    expect(kernelAccountContract2).toBeDefined()
  })

  it("checks the email in the registry is linked to the correct address", async () => {
    // Before checking email in registry
    if (!deployedAddress) {
      throw new Error("Account not deployed successfully in previous test")
    }

    // Get the email bytes from the processed JWT
    const emailBytes = processedJwt.email_bytes
    // Convert email bytes to fields for hashing
    const emailFields = bytesToFields(emailBytes)

    // Hash the email fields using Poseidon
    const preEmailHash = await poseidon2Hash(emailFields)

    // Get the subHash from the backend

    // Calculate final email hash using retrieved subHash
    emailHash1 = await poseidon2Hash([BigInt(subHash), preEmailHash])

    // Get the associated address from the registry
    const registryWallet = await getDeployedTestAccountsWallets(pxe)
    const registryContract = await EmailRegistryContract.at(
      emailRegistryAddress,
      registryWallet[0],
      emailRegistryContract.artifact,
    )

    const associatedAddress = await registryContract.methods
      .get_associated_address(emailHash1)
      .simulate()

    // Get the kernel account's address that we just deployed
    const expectedAddress = await kernelAccount2.getAddress().toString()

    //make sure it is not the deployer address
    expect(associatedAddress.toString()).not.toBe(deployer.getAddress().toString())
    // Check that they match
    expect(associatedAddress.toString()).to.equal(expectedAddress.toString())
  })

  it("changes the email", async () => {
    console.log("\n=== Starting email change test ===")

    // Check that the deployed account exists
    if (!kernelAccount2) {
      throw new Error("Account not deployed successfully in previous test")
    }

    // Calculate the new email hash from processed JWT
    const newEmailBytes = processedJwt3.email_bytes
    const newEmailFields = bytesToFields(newEmailBytes)
    const newPreEmailHash = poseidon2Hash(newEmailFields)
    const newEmailHash = poseidon2Hash([BigInt(subHash3), newPreEmailHash])

    // Use the deployed account with email to interact with the registry
    console.log("Using deployed account for email change...")

    const tx = await emailRegistryContract
      .withWallet(kernelAccount2) // Use the deployed account with email
      .methods.change_email(emailHash1, processedJwt3)
      .send({ fee: { paymentMethod: paymentMethod } })
      .wait()

    console.log("Email change transaction successful:", tx.txHash.toString())
    expect(tx).toBeDefined()

    await sendEmptyTxs(registryDeployer, pxe, 2)

    // Verify the email was registered correctly
    const newAddress = await emailRegistryContract
      .withWallet(kernelAccount2)
      .methods.get_associated_address(newEmailHash)
      .simulate()

    expect(newAddress.toString()).toBe(kernelAccount2.getAddress().toString())
  })

  it("removes the email", async () => {
    console.log("\n=== Starting email removal test ===")

    // Calculate email hash for the email we want to remove
    // Using the latest registered email (from the change_email test)
    const emailBytes = processedJwt3.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const preEmailHash = poseidon2Hash(emailFields)
    const emailHash = poseidon2Hash([BigInt(subHash3), preEmailHash])

    // Use deployed account to remove the email (important for authorization)
    console.log("Using deployed account for email removal...")

    const tx = await emailRegistryContract
      .withWallet(kernelAccount2)
      .methods.remove_email(emailHash)
      .send({ fee: { paymentMethod: paymentMethod } })
      .wait()

    console.log("Email removal transaction successful:", tx.txHash.toString())
    expect(tx).toBeDefined()

    await sendEmptyTxs(registryDeployer, pxe, 2)

    // Check the email is removed
    await expect(async () => {
      await emailRegistryContract
        .withWallet(kernelAccount2)
        .methods.get_associated_address(emailHash)
        .simulate()
    }).rejects.toThrow("address does not exist")
  })
})
