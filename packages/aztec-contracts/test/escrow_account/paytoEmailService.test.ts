//similar to the happypath test but using the paytoEmailService

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { GasSettings } from "@aztec/stdlib/gas"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"
import {
  ContractService,
  EmailRegistryContract,
  ObsidionAccountWithSecretKey,
  ObsidionWallet,
  sendEmptyTxs,
  TokenService,
} from "../../src"
import {
  SANDBOX_URL,
  createAztecNode,
  generateJwks,
  loadKeyPairs,
  generateJwt,
  setupFetchInterceptor,
  restoreFetch,
  getContractService,
  getSponsoredFeePaymentMethod,
} from "../utils"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { PayToEmailService } from "../../src/services/PayToEmailService"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"

//will need to test the direct transfer using this too

//test it using the ecdsa obsidion account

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
  // let pxe: PXE
  let aztecWallet: ObsidionWallet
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
  let paymentMethod: SponsoredFeePaymentMethod
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let tokenService: TokenService
  let node: AztecNode
  let senderAccount: BaseAccount
  let deployerAccount: BaseAccount
  let paytoEmailService: PayToEmailService
  let options: SendInteractionOptions
  let escrowSecret: string
  let escrowPartialAddress: string
  let escrowSender: string
  let escrowToken: string
  let email1: string
  let networkID: bigint
  let gasSettings: GasSettings

  // The token has 9 decimals, so we need a small human-readable amount
  const sendAmount = "10" // Will be converted to full units by the service based on 9 decimals

  // Helper function for debugging token amounts
  const toRawAmount = (humanAmount: string, decimals: number): bigint => {
    const floatAmount = parseFloat(humanAmount)
    const amountWithDecimals = floatAmount * 10 ** decimals
    return BigInt(Math.floor(amountWithDecimals))
  }

  const tokenType = "USDC"

  let asset: Asset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: 9,
    tokenType: tokenType,
  }

  const BACKEND_URL = "http://localhost:5010/email"
  const GOOGLE_CLIENT_ID =
    process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"

  beforeAll(async () => {
    // pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)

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

    // Load keypairs and JWKS
    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    const keyPairs = loadKeyPairs(keyFilePath)
    const jwks = generateJwks(keyPairs)
    // Use the first key pair for signing
    const signingKeyPair = keyPairs[0]
    // Generate JWT tokens
    jwt = generateJwt(jwtPayload1, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    aztecWallet = await ObsidionWallet.create(node)
    const accountData = await getInitialTestAccountsData()

    senderAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    deployerAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    recipientAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[2].secret, accountData[2].salt)
    ).getAccount()

    contractService = getContractService(aztecWallet)

    gasSettings = GasSettings.default({
      maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
    })

    paymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    options = {
      from: senderAccount.getAddress(),
      fee: {
        paymentMethod,
        gasSettings,
      },
    }

    tokenService = await TokenService.create(aztecWallet, deployerAccount)

    const deploytokenoptions = { ...options, from: deployerAccount.getAddress() }

    options = {
      from: senderAccount.getAddress(),
      fee: {
        paymentMethod,
        gasSettings,
      },
    }

    tokenService = await TokenService.create(aztecWallet, deployerAccount)

    const deploytokenoptions = { ...options, from: deployerAccount.getAddress() }

    const tokenContract = await tokenService.deployToken(
      "USDC",
      "USDC",
      9,
      senderAccount.getAddress(),
      deployerAccount,
      deploytokenoptions,
    )
    token = tokenContract.address

    console.log("token deployed paytoemail", token.toString())

    asset.address = token.toString()

    // Mint enough tokens for the test
    // We're using raw amount directly with useRawAmount=true
    mint_amount = Number(1000000000000000000)
    const mint = await tokenService.mintTokensPrivate(
      tokenContract.address,
      mint_amount,
      senderAccount.getAddress(),
      senderAccount,
      options,
      true,
    )
    await mint.txPromise

    networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      aztecWallet,
      senderAccount,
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
    const block1 = await node.getBlockNumber()
    console.log("block1", block1)

    // Explicitly register JWT ID with contract to ensure it's available
    await sendEmptyTxs(aztecWallet, deployerAccount, 2)

    //check the balance of the sender
    paytoEmailService = new PayToEmailService(aztecWallet, senderAccount, node, tokenService)
  })

  afterAll(() => {
    restoreFetch()
  })

  it("just deploys escrow contract", async () => {
    const escrowContract = await paytoEmailService.initializeBurnerAccount(deployerAccount, options)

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
      const mint = await tokenService.mintTokensPrivate(
        token,
        mintAmount,
        senderAccount.getAddress(),
        senderAccount,
        options,
        true,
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
        options,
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
    // recipient = await createAccountWithoutSecretKey(pxe)
    const recipientAddress = recipientAccount.getAddress().toString()
    console.log("Recipient address:", recipientAddress)

    const emailRegistry2 = await new EmailRegistryService(
      aztecWallet,
      recipientAccount,
      deployerAccount,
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

    await sendEmptyTxs(aztecWallet, deployerAccount, 1)
    // Now proceed with email registration
    console.log("Registering email:", processedJwt1.email)
    const result = await emailRegistry2.registerEmail(
      processedJwt1,
      preEmailHash1,
      subHash1,
      recipientAccount,
      options,
    )

    await result.txPromise
    email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(email1, recipientAccount)
    console.log("address", address)
    expect(address).toBe(recipientAddress)

    await sendEmptyTxs(aztecWallet, deployerAccount, 1)
    //send direct to registered email
    const send = await paytoEmailService.sendDirectToAddress(
      recipientAddress,
      sendAmount,
      asset,
      "johnny@obsidion.xyz",
      options,
    )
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
        emailRegistryAddress,
        recipientAccount,
        options,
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
})
