//same as the happy path, but use two pxes
// Updated to use PayToEmailService pattern

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  EmailRegistryContract,
  EmailRegistryService,
  TokenService,
  Visibility,
  ObsidionWalletTest,
} from "../../src"
import { PTENoDeployService } from "../../src/services/PTENoDeploy"
import {
  restoreFetch,
  setupTest,
  setupAdditionalPXE,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  LONG_TIMEOUT,
  createJwtPayload,
  setupJwtMocking,
  shouldProfile,
} from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"

const profile = shouldProfile()

export type Asset = {
  name: string
  symbol: string
  address: string
  decimals: number
  tokenType: string
}

const DEFAULT_ACCOUNT_INDEX = 0
const SENDER_ACCOUNT_INDEX = 1
const RECEIVER_ACCOUNT_INDEX = 2

describe("Pay to Email Two PXE", () => {
  // PXE 1 (Sender's PXE) - from setupTest
  let senderWallet: ObsidionWalletTest
  let node: AztecNode

  // PXE 2 (Receiver's PXE) - from setupAdditionalPXE
  let receiverWallet: ObsidionWalletTest

  // Accounts
  // PXE 1: Use single account (accounts[0]) for all operations
  let senderAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  // PXE 2: Use accounts[1] as receiver
  let receiverAccount: AccountWithSecretKey

  // Services
  let senderTokenService: TokenService
  let senderPayToEmailService: PTENoDeployService
  let receiverTokenService: TokenService
  let receiverPayToEmailService: PTENoDeployService
  let emailRegistryService: EmailRegistryService

  // Contracts and state
  let emailRegistryContract: EmailRegistryContract
  let emailRegistryAddress: AztecAddress
  let tokenAddress: AztecAddress

  // Escrow data from creation
  let payToEmailSecret: string
  let payToEmailPartialAddress: string
  let payToEmailSender: string
  let payToEmailToken: string
  let payToEmailInitHash: string
  let payToEmailClassID: string

  // JWT
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let processedJwt: any
  let preEmailHash: bigint

  // Test values
  const sendAmount = "1000" // Human-readable amount
  const tokenDecimals = 9
  const mintAmount = 1000000000000000000n // Large amount for testing

  let asset: Asset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: tokenDecimals,
    tokenType: "USDC",
  }

  beforeAll(async () => {
    // Setup JWT mocking
    const jwtPayload = createJwtPayload()
    const { jwt: generatedJwt } = setupJwtMocking(jwtPayload)
    jwt = generatedJwt

    // Setup first PXE using setupTest
    console.log("\n=== Setting up Sender PXE using setupTest ===")
    const senderSetup = await setupTest()
    node = senderSetup.wallet.node
    senderWallet = senderSetup.wallet
    deployerAccount = senderSetup.accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = senderSetup.accounts[SENDER_ACCOUNT_INDEX]

    console.log("Sender PXE created")
    console.log("Deployer account:", deployerAccount.getAddress().toString())
    console.log("Sender account:", senderAccount.getAddress().toString())

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment
    emailRegistryService = new EmailRegistryService(
      senderWallet,
      deployerAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("Email registry deployed at:", emailRegistryAddress.toString())

    // Update Google public keys
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash = processedJwt1.emailHash
    console.log("JWT processed, emailHash:", preEmailHash.toString())

    // Deploy token using TokenService
    senderTokenService = await TokenService.create(senderWallet, senderAccount)
    const tokenContract = await senderTokenService.deployToken("USDC", "USDC", tokenDecimals, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    tokenAddress = tokenContract.address
    asset.address = tokenAddress.toString()
    console.log("Token deployed at:", tokenAddress.toString())

    // Mint tokens to sender
    const mint = await senderTokenService.mintToken(
      tokenAddress,
      senderAccount.getAddress(),
      mintAmount.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )
    await mint.txPromise
    console.log("Tokens minted to sender")

    // Initialize PayToEmailService for sender
    senderPayToEmailService = new PTENoDeployService(
      senderWallet,
      senderAccount,
      senderTokenService,
      emailRegistryAddress,
    )
  }, LONG_TIMEOUT)

  // Restore the original fetch after all tests
  afterAll(async () => {
    restoreFetch()
    if (senderWallet) {
      await senderWallet.stop()
      console.log("Sender PXE stopped")
    }
    if (receiverWallet) {
      await receiverWallet.stop()
      console.log("Receiver PXE stopped")
    }
  })

  it(
    "sender sends money and creates the pay to email contract",
    async () => {
      // Check initial balance
      const initialBalance = await senderTokenService.getPrivateBalance(
        tokenAddress,
        senderAccount.getAddress(),
      )
      console.log("Sender initial balance:", initialBalance.toString())

      const from_claimable = Math.floor(Date.now() / 1000)
      const until_claimable = Math.floor(Date.now() / 1000) + 90 // 90 seconds

      // Create pay to email using the service
      const payToEmailResult = await senderPayToEmailService.createPayToEmail(
        "johnny@obsidion.xyz",
        sendAmount,
        asset,
        from_claimable,
        until_claimable,
        { profile },
      )
        await payToEmailResult.txPromise

      // Store pay to email data for the claim test
      payToEmailSecret = payToEmailResult.payToEmailSecret
      payToEmailPartialAddress = payToEmailResult.partialAddress
      payToEmailSender = payToEmailResult.senderAddress
      payToEmailToken = payToEmailResult.tokenAddress
      payToEmailInitHash = payToEmailResult.initHash
      payToEmailClassID = payToEmailResult.classID // will be known

      console.log("Pay to email created successfully:", {
        payToEmailSecret: payToEmailSecret ? "provided" : "missing",
        payToEmailPartialAddress: payToEmailPartialAddress ? "provided" : "missing",
        payToEmailSender: payToEmailSender ? "provided" : "missing",
        payToEmailToken: payToEmailToken ? "provided" : "missing",
      })

      // Check sender's balance after pay to email creation
      const senderBalance = await senderTokenService.getPrivateBalance(
        tokenAddress,
        senderAccount.getAddress(),
      )
      console.log("Sender balance after pay to email:", senderBalance.toString())

      const expectedDeduction = BigInt(Number(sendAmount) * 10 ** asset.decimals)
      expect(senderBalance).toBe(initialBalance - expectedDeduction)
    },
    LONG_TIMEOUT,
  )

  it(
    "receiver can claim the money using PayToEmailService on second PXE",
    async () => {
      // Setup second PXE using setupAdditionalPXE
      console.log("\n=== Setting up Receiver PXE using setupAdditionalPXE ===")
      const directory = 'pxe-niall'
      const receiverSetup = await setupAdditionalPXE(node, true, directory)
      receiverWallet = receiverSetup.wallet
      receiverAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
      console.log("Receiver PXE created")
      console.log("Receiver account:", receiverAccount.getAddress().toString())

      // Create TokenService for receiver's PXE
      receiverTokenService = await TokenService.create(receiverWallet, receiverAccount)

      // register the token in the receiver pxe
      const tokenArtifact = await senderTokenService['contractService'].getArtifactForContract('USDC');
      const tokenInstance = await node.getContract(tokenAddress);
      console.log("tokenInstance: ", tokenInstance)

      if (tokenInstance) {
        await receiverWallet.pxe.registerContract({
          instance: tokenInstance,
          artifact: tokenArtifact
        });
      }

      // make sure the token is registered in the receiver pxe
      // await receiverWallet.registerContract(tokenAddress, tokenContractArtifact);
      await (receiverTokenService as any).registerContracts();

      // Create PayToEmailService for receiver's PXE
      receiverPayToEmailService = new PTENoDeployService(
        receiverWallet,
        receiverAccount,
        receiverTokenService,
        emailRegistryAddress,
      )

      // Skip if pay to email data is missing
      if (!payToEmailSecret || !payToEmailSender || !payToEmailPartialAddress || !payToEmailToken) {
        console.warn("Skipping claim test - missing pay to email parameters")
        return
      }

      const balanceBefore = await receiverTokenService.getPrivateBalance(
        tokenAddress,
        receiverAccount.getAddress(),
      )
      console.log("Receiver balance before claim:", balanceBefore.toString())
      expect(balanceBefore).toBe(0n)

      console.log("Claiming payment with pay to email data...")
      const claimResult = await receiverPayToEmailService.claimPayment(
        payToEmailSecret,
        payToEmailSender,
        payToEmailPartialAddress,
        payToEmailToken,
        payToEmailInitHash,
        payToEmailClassID,
        processedJwt,
        receiverAccount,
        { profile },
      )
      await claimResult.txPromise
      console.log("Payment claimed successfully, txHash:", await claimResult.txHash)

      // Check the receiver's balance
      const receiverBalance = await receiverTokenService.getPrivateBalance(
        tokenAddress,
        receiverAccount.getAddress(),
      )
      console.log("Receiver balance after claim:", receiverBalance.toString())

      const expectedAmount = BigInt(Number(sendAmount) * 10 ** asset.decimals)
      // Receiver should have at least the expected amount from the escrow
      expect(receiverBalance).toBeGreaterThanOrEqual(expectedAmount)
    },
    LONG_TIMEOUT,
  )
})
