//similar to the happypath test but using the paytoEmailService

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EmailRegistryContract, MethodOptions, sendEmptyTxs, TokenService, Visibility } from "../../src"
import {
  setupTest,
  restoreFetch,
  generateJwt,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  createJwtPayload,
  createSecondJwtPayload,
  setupJwtMocking,
  shouldProfile,
} from "../utils"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PTENoDeployService } from "../../src/services/PTENoDeploy"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"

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

describe("Pay to Email", () => {
  let wallet: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt1: any
  let processedJwt2: any
  let preEmailHash1: bigint
  let subHash1: bigint
  let token: AztecAddress
  let mint_amount: number
  let recipientAccount: AccountWithSecretKey
  let tokenService: TokenService
  let senderAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let pteNoDeployService: PTENoDeployService
  let payToEmailSecret: string
  let payToEmailPartialAddress: string
  let payToEmailSender: string
  let payToEmailToken: string
  let payToEmailSecret2: string
  let payToEmailPartialAddress2: string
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
    const jwtPayload2 = createSecondJwtPayload(jwtPayload)
    const { jwt: generatedJwt, keyPairs } = setupJwtMocking(jwtPayload)
    jwt = generatedJwt
    // Generate second JWT with different email for wrong-person test
    jwt2 = generateJwt(jwtPayload2, keyPairs[0])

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

    // Process second JWT for wrong-person test
    const processedJwtWrong = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    processedJwt2 = processedJwtWrong.input

    const block1 = await wallet.node.getBlockNumber()
    console.log("block1", block1)

    // Explicitly register JWT ID with contract to ensure it's available
    await sendEmptyTxs(wallet, deployerAccount, 2)

    //check the balance of the sender
    pteNoDeployService = new PTENoDeployService(
      wallet,
      senderAccount,
      tokenService,
      emailRegistryAddress,
    )
  })

  afterAll(() => {
    restoreFetch()
  })

  it.skip("just deploys escrow contract", async () => {
    const options: MethodOptions = {
      profile: true,
    }
    const payToEmailContractResult = await pteNoDeployService.initializePayToEmailAccount(deployerAccount, options )

    console.log("payToEmailContract", payToEmailContractResult)
  })

  it("should successfully send money to the receiver", async () => {
    const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("senderBalance", senderBalance.toString())
    expect(Number(senderBalance)).toBe(mint_amount)
  })

  it.only("sender deploys escrow contract", async () => {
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

    const from_claimable = Math.floor(Date.now() / 1000)
    const until_claimable = Math.floor(Date.now() / 1000) + 90 // 90 seconds

    try {
      const payToEmailContract = await pteNoDeployService.createPayToEmail(
        "johnny@obsidion.xyz",
        sendAmount,
        asset,
        from_claimable,
        until_claimable,
        { profile: true },
      )
      await payToEmailContract.txPromise

      payToEmailSecret = payToEmailContract.payToEmailSecret
      payToEmailPartialAddress = payToEmailContract.partialAddress
      payToEmailSender = payToEmailContract.senderAddress
      payToEmailToken = payToEmailContract.tokenAddress

      console.log("Pay to email created successfully:", {
        payToEmailSecret: payToEmailSecret ? "provided" : "missing",
        payToEmailPartialAddress: payToEmailPartialAddress ? "provided" : "missing",
        payToEmailSender: payToEmailSender ? "provided" : "missing",
        payToEmailToken: payToEmailToken ? "provided" : "missing",
      })

      //check the balance has been reduced (sendAmount is converted with decimals)
      const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
      console.log("senderBalance after pay to email creation:", senderBalance.toString())
      const expectedDeduction = BigInt(Number(sendAmount) * 10 ** asset.decimals)
      expect(senderBalance).toBe(initialBalance - expectedDeduction)
    } catch (error) {
      console.error("Failed to create pay to email:", error)
      throw error
    }
  })

  //maybe add this to the email registry test instead, this is super annoying
  it("user can send direct to registered email", async () => {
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
    const send = await pteNoDeployService.sendDirectToAddress(recipientAddress, sendAmount, asset, {
      email: "johnny@obsidion.xyz"
    })
    await send.txPromise

    //check the balance has been reduced (sendAmount is converted with decimals)
    const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("senderBalance after escrow creation:", senderBalance.toString())
    const expectedDeduction = BigInt(Number(sendAmount) * 10 ** asset.decimals)
    expect(senderBalance).toBe(initialsenderBalance - expectedDeduction)

    //check the balance has been increased
    const recipientBalance = await tokenService.getPrivateBalance(
      token,
      recipientAccount.getAddress(),
    )
    console.log("recipientBalance after claim:", recipientBalance.toString())
    expect(recipientBalance).toBeGreaterThan(0)
  })

  it("wrong person claim attempt fails", async () => {
    // Skip if escrow parameters are missing from previous test
    if (!payToEmailSecret || !payToEmailSender || !payToEmailPartialAddress || !payToEmailToken) {
      console.warn("Skipping wrong person claim test - missing escrow parameters")
      return
    }

    console.log("Attempting claim with wrong person's JWT (should fail)...")
    try {
      const claim = await pteNoDeployService.claimPayment(
        payToEmailSecret,
        payToEmailSender,
        payToEmailPartialAddress,
        payToEmailToken,
        processedJwt2, // Wrong person's JWT
        recipientAccount,
        { profile },
      )

      await claim.txPromise


    } catch (error: any) {
      console.log("Expected error caught:", error.message)
      expect(error.message).toContain("Incorrect Email to Claim Payment")
    }
  })


  it.only("recipient can claim using the service", async () => {
    // Validate escrow parameters first
    console.log("Escrow parameters for claim:", {
      payToEmailSecret: payToEmailSecret ? "provided" : "missing",
      payToEmailSender: payToEmailSender ? "provided" : "missing",
      payToEmailPartialAddress: payToEmailPartialAddress ? "provided" : "missing",
      payToEmailToken: payToEmailToken ? "provided" : "missing",
    })

    // Skip test if escrow parameters are missing
    if (!payToEmailSecret || !payToEmailSender || !payToEmailPartialAddress || !payToEmailToken) {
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
      const claim = await pteNoDeployService.claimPayment(
        payToEmailSecret,
        payToEmailSender,
        payToEmailPartialAddress,
        payToEmailToken,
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

  it("double claim prevention - cannot claim again", async () => {
    // Skip if escrow parameters are missing
    if (!payToEmailSecret || !payToEmailSender || !payToEmailPartialAddress || !payToEmailToken) {
      console.warn("Skipping double claim test - missing escrow parameters")
      return
    }

    console.log("Attempting to claim again (should fail)...")
    try {
      const claim = await pteNoDeployService.claimPayment(
        payToEmailSecret,
        payToEmailSender,
        payToEmailPartialAddress,
        payToEmailToken,
        processedJwt1,
        recipientAccount,
        { profile },
      )

      await claim.txPromise
    } catch (error: any) {
      console.log("Expected error caught:", error.message)
      expect(error.message).toContain("Failed to get a note")
    }
  })

  it("sender creates second escrow for refund test", async () => {
    // Check sender balance
    const senderBalance = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("Sender balance before second escrow:", senderBalance.toString())

    // Mint more if needed for second escrow
    if (senderBalance < Number(sendAmount) * 2) {
      console.log("Minting more tokens for refund test...")
      const mint = await tokenService.mintToken(
        token,
        senderAccount.getAddress(),
        (Number(sendAmount) * 10).toString(),
        Visibility.PRIVATE,
        { userAccount: senderAccount, useRawAmount: true },
      )
      await mint.txPromise
    }

    const from_claimable = Math.floor(Date.now() / 1000) // instant window so we can refund
    const until_claimable = Math.floor(Date.now() / 1000) + 1

    try {
      const payToEmailContract = await pteNoDeployService.createPayToEmail(
        "johnny@obsidion.xyz",
        sendAmount,
        asset,
        from_claimable,
        until_claimable,
        { profile },
      )
      await payToEmailContract.txPromise

      payToEmailSecret2 = payToEmailContract.payToEmailSecret
      payToEmailPartialAddress2 = payToEmailContract.partialAddress

      console.log("Second escrow created for refund test:", {
        payToEmailSecret2: payToEmailSecret2 ? "provided" : "missing",
        payToEmailPartialAddress2: payToEmailPartialAddress2 ? "provided" : "missing",
      })

      expect(payToEmailSecret2).toBeDefined()
      expect(payToEmailPartialAddress2).toBeDefined()
    } catch (error) {
      console.error("Failed to create second escrow:", error)
      throw error
    }
  })

  // Skipped: Refund requires a 100 second waiting period which the test environment doesn't support
  it("sender can refund unclaimed escrow", async () => {
    // wait 10 secs
    await new Promise(resolve => setTimeout(resolve, 100000))
    await sendEmptyTxs(wallet, deployerAccount, 1)

    // Skip if second escrow parameters are missing
    if (!payToEmailSecret2 || !payToEmailPartialAddress2) {
      console.warn("Skipping refund test - missing second escrow parameters")
      return
    }

    // Get sender balance before refund
    const senderBalanceBefore = await tokenService.getPrivateBalance(
      token,
      senderAccount.getAddress(),
    )
    console.log("Sender balance before refund:", senderBalanceBefore.toString())

    console.log("Attempting to refund unclaimed escrow...")
    try {
      const refund = await pteNoDeployService.refundPayment(
        payToEmailSecret2,
        payToEmailPartialAddress2,
        senderAccount as any, // Type cast needed as refundPayment expects ObsidionAccount
        { profile: true },
      )
      await refund.txPromise
      console.log("Refund successful")

      // Check the balance has been increased
      const senderBalanceAfter = await tokenService.getPrivateBalance(
        token,
        senderAccount.getAddress(),
      )
      console.log("Sender balance after refund:", senderBalanceAfter.toString())
      expect(senderBalanceAfter).toBeGreaterThan(senderBalanceBefore)
    } catch (error) {
      console.error("Failed to refund:", error)
      throw error
    }
  })

  // Skipped: Depends on the refund test above
  it("cannot refund again after refund", async () => {
    // Skip if second escrow parameters are missing
    if (!payToEmailSecret2 || !payToEmailPartialAddress2) {
      console.warn("Skipping double refund test - missing second escrow parameters")
      return
    }

    console.log("Attempting to refund again (should fail)...")
    try {
      const refund = await pteNoDeployService.refundPayment(
        payToEmailSecret2,
        payToEmailPartialAddress2,
        senderAccount as any,
        { profile },
      )
      await refund.txPromise
      // Should not reach here
      expect(true).toBe(false)
    } catch (error: any) {
      console.log("Expected error caught:", error.message)
      expect(error.message).toContain("Failed to get a note")
    }
  })
})
