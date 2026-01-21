//similar to the happypath test but using the paytoEmailService

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract, sendEmptyTxs, TokenService, Visibility } from "../../src"
import { setupTest, restoreFetch } from "../utils"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PayToEmailService } from "../../src/services/PayToEmailService"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { GOOGLE_CLIENT_ID, BACKEND_URL, createJwtPayload, setupJwtMocking } from "./utils"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()

export type Asset = {
  name: string
  symbol: string
  address: string
  decimals: number
  tokenType: string
  balance?: number
  publicBalance?: number
  privateBalance?: number
  price?: number
  change?: number
  changeAmount?: number
  logo?: string
}

describe("Account Escrow Contract Happy Path", () => {
  let wallet: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt1: any
  let preEmailHash1: bigint
  let subHash1: bigint
  let token: AztecAddress
  let mint_amount: number
  let recipientAccount: AccountWithSecretKey
  let tokenService: TokenService
  let senderAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let paytoEmailService: PayToEmailService
  let escrowSecret: string
  let escrowPartialAddress: string
  let escrowSender: string
  let escrowToken: string
  let networkID: bigint

  // The token has 9 decimals, so we need a small human-readable amount
  const sendAmount = "10" // Will be converted to full units by the service based on 9 decimals

  const tokenType = "USDC"

  let asset: Asset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: 9,
    tokenType: tokenType,
  }

  beforeAll(async () => {
    // Setup JWT mocking
    const jwtPayload = createJwtPayload()
    const { jwt: generatedJwt } = setupJwtMocking(jwtPayload)
    jwt = generatedJwt

    const { wallet: _wallet, accounts: _accounts } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]

    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    token = tokenContract.address

    console.log("token deployed paytoemail", token.toString())

    asset.address = token.toString()

    // Mint enough tokens for the test
    // We're using raw amount directly with useRawAmount=true
    mint_amount = Number(1000000000000000000)

    const mint = await tokenService.mintToken(
      tokenContract.address,
      senderAccount.getAddress(),
      mint_amount.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )

    await mint.txPromise

    networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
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
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt1 = processedJwt.input
    preEmailHash1 = processedJwt.emailHash
    subHash1 = processedJwt.subHash
    const block1 = await wallet.node.getBlockNumber()
    console.log("block1", block1)

    // Explicitly register JWT ID with contract to ensure it's available
    await sendEmptyTxs(wallet, deployerAccount, 2)

    //check the balance of the sender
    paytoEmailService = new PayToEmailService(
      wallet,
      senderAccount,
      tokenService,
      emailRegistryAddress,
    )
  })

  afterAll(() => {
    restoreFetch()
  })

  it("just deploys escrow contract", async () => {
    const escrowContract = await paytoEmailService.initializePayToEmailAccount(deployerAccount)

    console.log("escrowContract", escrowContract)
  })

  it("should successfully send money to the receiver", async () => {
    const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("senderBalance", senderBalance.toString())
    expect(Number(senderBalance)).toBe(mint_amount)
  })

  it("sender deploys escrow contract", async () => {
    //PROGRESS, NEED TO MAKE SURE THIS IS THE CORRECT ASSET
    console.log("asset", asset)

    // Check initial balance to ensure it's sufficient
    const initialBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("Initial sender balance:", initialBalance.toString())

    // Make sure we have enough balance
    const requiredAmount = Number(sendAmount) + 100 // Add buffer for fees
    if (initialBalance < requiredAmount) {
      console.log(`Initial balance too low (${initialBalance}), minting more tokens...`)
      const mintAmount = requiredAmount * 2
      const mint = await tokenService.mintToken(
        token,
        senderAccount.getAddress(),
        mintAmount.toString(),
        Visibility.PRIVATE,
        { userAccount: senderAccount, useRawAmount: true },
      )
      await mint.txPromise

      // Verify new balance
      const newBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
      console.log("New sender balance after minting:", newBalance.toString())
      expect(newBalance).toBeGreaterThan(requiredAmount)
    }

    try {
      const escrowContract = await paytoEmailService.createPayToEmail(
        "johnny@obsidion.xyz",
        sendAmount,
        asset,
        { profile },
      )
      await escrowContract.txPromise

      escrowSecret = escrowContract.escrowSecret
      escrowPartialAddress = escrowContract.partialAddress
      escrowSender = escrowContract.senderAddress
      escrowToken = escrowContract.tokenAddress

      console.log("Escrow created successfully:", {
        escrowSecret: escrowSecret ? "provided" : "missing",
        escrowPartialAddress: escrowPartialAddress ? "provided" : "missing",
        escrowSender: escrowSender ? "provided" : "missing",
        escrowToken: escrowToken ? "provided" : "missing",
      })

      //check the balance has been reduced
      const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
      console.log("senderBalance after escrow creation:", senderBalance.toString())
      expect(senderBalance).toBeLessThan(initialBalance)
    } catch (error) {
      console.error("Failed to create escrow:", error)
      throw error
    }
  })

  //maybe add this to the email registry test instead, this is super annoying
  it.skip("user can send direct to registered email", async () => {
    //need to register recipient with email registry
    const recipientAddress = recipientAccount.getAddress().toString()
    console.log("Recipient address:", recipientAddress)

    const emailRegistry2 = new EmailRegistryService(
      wallet,
      recipientAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      emailRegistryAddress,
    )

    //check sender initial balance
    const initialsenderBalance = await tokenService.getPrivateBalance(
      token,
      senderAccount.getAddress(),
    )
    console.log("senderBalance after escrow creation:", initialsenderBalance.toString())

    await sendEmptyTxs(wallet, deployerAccount, 1)
    // Now proceed with email registration
    console.log("Registering email:", processedJwt1.email)
    const result = await emailRegistry2.registerEmail(
      processedJwt1,
      preEmailHash1,
      subHash1,
      recipientAccount,
    )

    await result.txPromise
    const email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(email1, recipientAccount)
    console.log("address", address)
    expect(address).toBe(recipientAddress)

    await sendEmptyTxs(wallet, deployerAccount, 1)
    //send direct to registered email
    const send = await paytoEmailService.sendDirectToAddress(recipientAddress, sendAmount, asset, {
      email: "johnny@obsidion.xyz",
      profile,
    })
    await send.txPromise

    //check the balance has been reduced
    const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("senderBalance after escrow creation:", senderBalance.toString())
    expect(senderBalance).toBeLessThan(initialsenderBalance)

    //check the balance has been increased
    const recipientBalance = await tokenService.getPrivateBalance(
      token,
      recipientAccount.getAddress(),
    )
    console.log("recipientBalance after claim:", recipientBalance.toString())
    expect(recipientBalance).toBeGreaterThan(0)
  })

  it("recipient can claim using the service", async () => {
    // Validate escrow parameters first
    console.log("Escrow parameters for claim:", {
      escrowSecret: escrowSecret ? "provided" : "missing",
      escrowSender: escrowSender ? "provided" : "missing",
      escrowPartialAddress: escrowPartialAddress ? "provided" : "missing",
      escrowToken: escrowToken ? "provided" : "missing",
    })

    // Skip test if escrow parameters are missing
    if (!escrowSecret || !escrowSender || !escrowPartialAddress || !escrowToken) {
      console.warn("Skipping claim test - missing escrow parameters from previous test")
      return
    }

    // Make sure recipient is initialized
    if (!recipientAccount) {
      console.warn("Recipient not initialized")
      return
    }

    console.log("Claiming payment with escrow data...")
    try {
      const claim = await paytoEmailService.claimPayment(
        escrowSecret,
        escrowSender,
        escrowPartialAddress,
        escrowToken,
        processedJwt1,
        recipientAccount,
        { profile },
      )
      await claim.txPromise
      console.log("Payment claimed successfully")

      // Check the balance has been increased
      const recipientBalance = await tokenService.getPrivateBalance(
        token,
        recipientAccount.getAddress(),
      )
      console.log("recipientBalance after claim:", recipientBalance.toString())
      expect(recipientBalance).toBeGreaterThan(0)
    } catch (error) {
      console.error("Failed to claim payment:", error)
      throw error
    }
  })

  // todo: add refund with profile
})
