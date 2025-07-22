// this is going to be a test for the account escrow contract
//for the happy path, i will need to deploy the email registry to get the jwk_id and aud_hash in there first.

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { AccountEscrowContract, EmailRegistryContract } from "../../src/artifacts/index.js"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  BatchCall,
  createLogger,
  createPXEClient,
  DeployMethod,
  deriveKeys,
  Fr,
  loadContractArtifact,
  NoirCompiledContract,
  PXE,
} from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"
import { encodeJwtInput, prepareJwtFromGoogle } from "../../src/email/utils.js"
import { PublicKeyRegistry } from "../../src/email"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { calculateTotalGates, createAccount, createAztecNode, deployToken } from "../helper.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { EmailRegistryService } from "../../src/services/EmailRegistryService.js"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"
import { ContractName, ContractService } from "../../src/services/ContractService.js"
import { TokenService } from "../../src/services/TokenService.js"

//@ts-ignore
// import { TokenContract } from "@defi-wonderland/aztec-standards"
import { TokenContract } from "../../src/artifacts/Token.js"

import dotenv from "dotenv"
dotenv.config()

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

// pnpm test test/email/emailRegistry.test.ts

describe("Account Escrow Contract Happy Path", () => {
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
  let preEmailHash1: bigint
  let preEmailHash2: bigint
  let subHash: bigint
  let subHash2: bigint
  let sender: AccountWalletWithSecretKey
  let receiver: AccountWalletWithSecretKey
  let tokenOwner: AccountWalletWithSecretKey
  let token: TokenContract
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let logger = createLogger("escrow_ac_hp")
  let mint_amount: bigint
  let paymentMethod: SponsoredFeePaymentMethod
  let escrowContract: AccountEscrowContract
  let send_amount: bigint
  let wallets: AccountWalletWithSecretKey[]
  let contractService: ContractService
  let tokenService: TokenService
  let node: AztecNode

  // let wallets: AccountWalletWithSecretKey[]
  const MONEY = 1000000000000000000000000000
  const tokenType = "USDC"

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
    node = await createAztecNode(SANDBOX_URL)
    contractService = ContractService.getInstance(
      node,
      pxe,
      "sandbox",
      process.env.USE_LOCAL_ARTIFACT === "true"
        ? {
            useHardcodedArtifact: true,
            useLocalArtifactForToken: true,
          }
        : undefined,
    )
    tokenService = await TokenService.create(pxe, node, registryDeployer)

    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    wallets = await getDeployedTestAccountsWallets(pxe)
    registryDeployer = wallets[0]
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
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    // Update Google public keys using the service
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const Jwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash1 = processedJwt1.emailHash
    subHash = processedJwt1.subHash
    processedJwt2 = Jwt2.input
    preEmailHash2 = Jwt2.emailHash
    subHash2 = Jwt2.subHash
    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    calculatedSubHash = subHash.toString()
    subHashBigInt = BigInt(subHash)

    const { wallet: deployedAccountwallet, secretKey: deployedAccountSecretKey } =
      await createAccount(pxe)
    sender = deployedAccountwallet

    const { wallet: receiverwallet, secretKey: receiverSecretKey } = await createAccount(pxe)
    receiver = receiverwallet

    const { wallet: tokenOwnerwallet, secretKey: tokenOwnerSecretKey } = await createAccount(pxe)
    tokenOwner = tokenOwnerwallet

    const {
      contract: TokenContract,
      instance: tokenInstance,
      artifact: tokenArtifact,
    } = await deployToken(tokenOwner, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe)
    token = TokenContract as TokenContract

    //mint tokens to the sender
    mint_amount = 1000000n
    const mintToSenderTx = await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount)
      .send({ fee: { paymentMethod } })
      .wait()

    //check the balance of the sender
    const senderBalance = await token
      .withWallet(tokenOwner)
      .methods.balance_of_private(sender.getAddress())
      .simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("sender sends money and deploys the escrow contract", async () => {
    send_amount = 1000n
    const escrowSecret = Fr.random()
    const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys

    const artifact = await contractService.getArtifactForContract("accountEscrow")

    console.log("deploying")
    // Initialize the deployment method
    const deployMethod = await AccountEscrowContract.deployWithPublicKeys(
      escrowPublicKeys,
      sender,
      send_amount,
      preEmailHash1,
      token.address,
      artifact,
    )

    // Register the not-yet-deployed contract
    escrowContract = await deployMethod.register()

    // Get the address that the contract will have once deployed
    const escrowAddress = escrowContract.address

    const partialAddress = await escrowContract.partialAddress

    // Register the contract account with PXE
    await pxe.registerAccount(escrowSecret, partialAddress)

    // Create the transfer call
    const transferMethod = token.methods.transfer_private_to_private(
      sender.getAddress(),
      escrowAddress,
      send_amount,
      0,
    )

    // //just deploy the contract
    // const deployTx = await deployMethod.profile({profileMode: "gates"})
    // console.log("deployTx", deployTx)
    // const deployTotalGates = calculateTotalGates(deployTx)
    // console.log("Deploy total gates:", deployTotalGates)

    // Batch the deployment and transfer together
    await new BatchCall(sender, [deployMethod, transferMethod])
      .send({ fee: { paymentMethod } })
      .wait()

    // Check the balance of the sender
    const senderBalance = await token
      .withWallet(tokenOwner)
      .methods.balance_of_private(sender.getAddress())
      .simulate()

    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount - send_amount)
  })

  it("wrong person claim first, fails", async () => {
    //new acocunt
    const { wallet: wrongPerson, secretKey: wrongPersonSecretKey } = await createAccount(pxe)

    //claim
    await expect(
      escrowContract
        .withWallet(wrongPerson)
        .methods.claim(encodeJwtInput(processedJwt2), emailRegistryAddress)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
  })

  it("sender can claim the money from the escrow contract", async () => {
    //this is all in the same pxe so we do not need to register the contract again

    //claim profile
    const claimProfile = await escrowContract
      .withWallet(receiver)
      .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
      .profile({ profileMode: "gates" })
    console.log("claimProfile", claimProfile)
    const claimTotalGates = calculateTotalGates(claimProfile)
    console.log("Claim total gates:", claimTotalGates)

    //receiver calls the claim method
    const claimMethod = await escrowContract
      .withWallet(receiver)
      .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
      .send({ fee: { paymentMethod } })
      .wait()
    expect(claimMethod).toBeDefined()

    console.log("claimMethod", claimMethod)

    //check the balance of the receiver
    const receiverBalance = await token
      .withWallet(receiver)
      .methods.balance_of_private(receiver.getAddress())
      .simulate()
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(send_amount)
  })

  it("cannot claim again", async () => {
    //claim profile
    await expect(
      escrowContract
        .withWallet(receiver)
        .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
  })

  it.skip("refund the money to the sender", async () => {
    //sender balance before refund
    const senderBalanceBeforeRefund = await token
      .withWallet(sender)
      .methods.balance_of_private(sender.getAddress())
      .simulate()
    console.log("senderBalanceBeforeRefund", senderBalanceBeforeRefund)

    //profile the refund
    const refundProfile = await escrowContract
      .withWallet(sender)
      .methods.refund_deposit(preEmailHash1)
      .profile({ profileMode: "gates" })
    console.log("refundProfile", refundProfile)
    const refundTotalGates = calculateTotalGates(refundProfile)
    console.log("Refund total gates:", refundTotalGates)

    //refund the money to the sender
    const refundMethod = await escrowContract
      .withWallet(sender)
      .methods.refund_deposit(preEmailHash1)
      .send({ fee: { paymentMethod } })
      .wait()
    expect(refundMethod).toBeDefined()

    //check the balance of the sender
    const senderBalance = await token
      .withWallet(sender)
      .methods.balance_of_private(sender.getAddress())
      .simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(senderBalanceBeforeRefund + send_amount)
  })

  it.skip("cannot refund again", async () => {
    //profile the refund
    await expect(
      escrowContract
        .withWallet(sender)
        .methods.refund_deposit(preEmailHash1)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
  })

  it.skip("cannot claim after refund", async () => {
    //claim profile
    await expect(
      escrowContract
        .withWallet(receiver)
        .methods.claim(processedJwt, emailRegistryAddress)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
  })
})
