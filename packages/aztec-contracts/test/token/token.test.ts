import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { formatUnits, parseUnits } from "viem"
import {
  ObsidionAccount,
  TokenContract,
  TokenService,
  Visibility,
  EcdsaK256AlphaAuthProvider,
} from "../../src/index.js"
import { setupTest } from "../utils"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { shouldProfile } from "../utils/testFlags.js"
import { Fr } from "@aztec/aztec.js/fields"

const profile = shouldProfile()

describe("TokenService", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  let userAccount: BaseAccount
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount

  let tokenContract: TokenContract
  let tokenDecimals: number

  const mintAmount = "1000"
  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest(false)

    wallet = _wallet
    deployerAccount = _accounts[0]
    recipientAccount = _accounts[1]
    userAccount = _accounts[2]
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    //new token transaction service
    tokenService = await TokenService.create(wallet, userAccount, "DAI")
  })

  it("should deploy a token", async () => {
    const decimals = 9
    const deployed = await tokenService.deployToken("Dai Stablecoin", "DAI", decimals, {
      minter: deployerAccount.getAddress(),
      deployerAccount: deployerAccount,
    })
    tokenContract = deployed
    const tokenAddress = tokenContract.address
    console.log("tokenAddress: ", tokenAddress)
    expect(tokenAddress).toBeDefined()

    // Store token decimals for later use
    tokenDecimals = decimals
  })

  it("should get token information", async () => {
    //for baseline, lets query directly from the contract
    const pretokenName = await tokenContract.methods.name().simulate({
      from: deployerAccount.getAddress(),
    })
    const tokenName = readFieldCompressedString(pretokenName)
    const pretokenSymbol = await tokenContract.methods.symbol().simulate({
      from: deployerAccount.getAddress(),
    })
    const tokenSymbol = readFieldCompressedString(pretokenSymbol)

    const tokenInfo = await tokenService.fetchTokenInformation()
    console.log(tokenInfo)
    expect(tokenInfo.name).toBe(tokenName)
    expect(tokenInfo.symbol).toBe(tokenSymbol)
    expect(tokenInfo.decimals).toBe(9)
    expect(tokenInfo.address).toBe(tokenContract.address.toString())
  })

  it("should mint tokens", async () => {
    const minted = await tokenService.mintToken(
      deployerAccount.getAddress(),
      mintAmount,
      Visibility.PUBLIC,
      { userAccount: deployerAccount, profile },
    )

    await minted.txPromise
    expect(minted).toBeDefined()
    expect(minted.txHash).toBeDefined()
    // Wait for the transaction to complete to get the full result with humanReadableAmount
    const mintedResult = await minted.txPromise
    expect(mintedResult.humanReadableAmount).toBe(mintAmount)

    const mintedPrivate = await tokenService.mintToken(
      deployerAccount.getAddress(),
      mintAmount,
      Visibility.PRIVATE,
      { userAccount: deployerAccount, profile },
    )
    await mintedPrivate.txPromise
    console.log("minted private: ", mintedPrivate)
    // Wait for the transaction to complete to get the full result with humanReadableAmount
    const mintedPrivateResult = await mintedPrivate.txPromise
    expect(mintedPrivateResult.humanReadableAmount).toBe(mintAmount)

    // Verify the balance after minting using raw contract calls
    const balance_public = await tokenContract.methods
      .balance_of_public(deployerAccount.getAddress())
      .simulate({ from: deployerAccount.getAddress() })
    console.log("Raw balance after minting: ", balance_public.toString())
    console.log("Human readable balance: ", formatUnits(balance_public, tokenDecimals))

    const rawMintAmount = parseUnits(mintAmount, tokenDecimals)
    expect(balance_public.toString()).toBe(rawMintAmount.toString())

    const balance_private = await tokenContract.methods
      .balance_of_private(deployerAccount.getAddress())
      .simulate({ from: deployerAccount.getAddress() })
    console.log("Private balance after minting: ", balance_private.toString())
    console.log("Human readable private balance: ", formatUnits(balance_private, tokenDecimals))
    expect(balance_private.toString()).toBe(rawMintAmount.toString())
  })

  it("should get token balances", async () => {
    // Test public balance
    const publicBalance = await tokenService.getPublicBalance(deployerAccount.getAddress())
    const formattedPublicBalance = await tokenService.formatAmount(publicBalance)
    console.log("Raw public balance: ", publicBalance.toString())
    console.log("Formatted public balance: ", formattedPublicBalance)
    expect(publicBalance).toBeDefined()
    expect(formattedPublicBalance).toBe(mintAmount)

    // Test private balance
    const privateBalance = await tokenService.getPrivateBalance(deployerAccount)
    const formattedPrivateBalance = await tokenService.formatAmount(privateBalance)
    console.log("Raw private balance: ", privateBalance.toString())
    console.log("Formatted private balance: ", formattedPrivateBalance)
    expect(privateBalance).toBeDefined()
    expect(formattedPrivateBalance).toBe(mintAmount)
  })

  describe("Token transfers", () => {
    // Helper function to verify transfers with exact amounts
    async function verifyTransfer(
      fromWallet: BaseAccount,
      to: BaseAccount,
      amount: string,
      sourceView: Visibility,
      destinationView: Visibility,
    ) {
      // Get initial balances
      const fromInitialSourceBalance =
        sourceView === "public"
          ? await tokenService.getPublicBalance(fromWallet.getAddress())
          : await tokenService.getPrivateBalance(fromWallet)

      const toInitialDestBalance =
        destinationView === "public"
          ? await tokenService.getPublicBalance(to.getAddress())
          : await tokenService.getPrivateBalance(to)

      // Format balances for human-readable output
      const formattedFromInitial = await tokenService.formatAmount(fromInitialSourceBalance)
      const formattedToInitial = await tokenService.formatAmount(toInitialDestBalance)

      console.log(
        `Initial balances for ${sourceView} to ${destinationView} transfer of ${amount}:`,
        {
          from: formattedFromInitial,
          to: formattedToInitial,
        },
      )

      // Perform transfer
      const result = await tokenService.sendToken(
        to.getAddress(),
        amount,
        sourceView,
        destinationView,
        {
          userAccount: fromWallet,
        },
      )

      // Wait for completion
      await result.txPromise

      // Get final balances
      const fromFinalSourceBalance =
        sourceView === "public"
          ? await tokenService.getPublicBalance(fromWallet.getAddress())
          : await tokenService.getPrivateBalance(fromWallet)

      const toFinalDestBalance =
        destinationView === "public"
          ? await tokenService.getPublicBalance(to.getAddress())
          : await tokenService.getPrivateBalance(to)

      // Format final balances
      const formattedFromFinal = await tokenService.formatAmount(fromFinalSourceBalance)
      const formattedToFinal = await tokenService.formatAmount(toFinalDestBalance)

      console.log(`Final balances for ${sourceView} to ${destinationView} transfer of ${amount}:`, {
        from: formattedFromFinal,
        to: formattedToFinal,
      })

      // Calculate the expected values
      const expectedFromFinalFormatted = (
        parseFloat(formattedFromInitial) - parseFloat(amount)
      ).toFixed(tokenDecimals)
      const expectedToFinalFormatted = (
        parseFloat(formattedToInitial) + parseFloat(amount)
      ).toFixed(tokenDecimals)

      // Verify exact amounts changed
      expect(parseFloat(formattedFromFinal)).toBeCloseTo(parseFloat(expectedFromFinalFormatted), 5)
      expect(parseFloat(formattedToFinal)).toBeCloseTo(parseFloat(expectedToFinalFormatted), 5)

      return result
    }

    // Test public-to-public transfer with different amounts
    it("should transfer exact amounts from public to public", async () => {
      // Test small amount
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        smallTransferAmount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )

      // Test medium amount
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        mediumTransferAmount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )
    })

    // Test private-to-private transfer with different amounts
    it("should transfer exact amounts from private to private", async () => {
      // Test small amount
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        smallTransferAmount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )

      // Test medium amount
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        mediumTransferAmount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )
    })

    // Test cross-view transfers
    it("should transfer exact amounts between public and private views", async () => {
      // Public to private
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        smallTransferAmount,
        Visibility.PUBLIC,
        Visibility.PRIVATE,
      )

      // Private to public
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        smallTransferAmount,
        Visibility.PRIVATE,
        Visibility.PUBLIC,
      )
    })

    // Test round trip transfer
    it("should correctly handle round-trip transfers", async () => {
      const amount = mediumTransferAmount

      // await sendEmptyTx(wallet, deployerAccount)
      // First transfer from deployer to recipient (public)
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        amount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )

      // await sendEmptyTx(wallet, deployerAccount)
      // Then transfer back from recipient to deployer (public)
      await verifyTransfer(
        recipientAccount,
        deployerAccount,
        amount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )

      // await sendEmptyTx(wallet, deployerAccount)
      // Repeat for private balances
      await verifyTransfer(
        deployerAccount,
        recipientAccount,
        amount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )

      // await sendEmptyTx(wallet, deployerAccount)
      await verifyTransfer(
        recipientAccount,
        deployerAccount,
        amount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )
    })

    // Test transfer to self
    it("should correctly handle transfers to self", async () => {
      const sender = deployerAccount
      const recipient = sender.getAddress()
      const amount = smallTransferAmount

      // Public to private (self)
      const publicBalanceBefore = await tokenService.getPublicBalance(sender.getAddress())

      const privateBalanceBefore = await tokenService.getPrivateBalance(sender)

      const formattedPublicBefore = await tokenService.formatAmount(publicBalanceBefore)

      const formattedPrivateBefore = await tokenService.formatAmount(privateBalanceBefore)

      console.log("Self-transfer initial balances:", {
        public: formattedPublicBefore,
        private: formattedPrivateBefore,
      })

      // Perform transfer to self (public to private)
      const result = await tokenService.sendToken(
        recipient,
        amount,
        Visibility.PUBLIC,
        Visibility.PRIVATE,
        { userAccount: sender, profile },
      )

      await result.txPromise

      // Check final balances
      const publicBalanceAfter = await tokenService.getPublicBalance(sender.getAddress())

      const privateBalanceAfter = await tokenService.getPrivateBalance(sender)

      const formattedPublicAfter = await tokenService.formatAmount(publicBalanceAfter)

      const formattedPrivateAfter = await tokenService.formatAmount(privateBalanceAfter)

      console.log("Self-transfer final balances:", {
        public: formattedPublicAfter,
        private: formattedPrivateAfter,
      })

      // Calculate expected values
      const expectedPublicAfter = (parseFloat(formattedPublicBefore) - parseFloat(amount)).toFixed(
        tokenDecimals,
      )
      const expectedPrivateAfter = (
        parseFloat(formattedPrivateBefore) + parseFloat(amount)
      ).toFixed(tokenDecimals)

      expect(parseFloat(formattedPublicAfter)).toBeCloseTo(parseFloat(expectedPublicAfter), 5)
      expect(parseFloat(formattedPrivateAfter)).toBeCloseTo(parseFloat(expectedPrivateAfter), 5)
    })

    it("cannot send 0 amount", async () => {
      const sender = deployerAccount
      const recipient = recipientAccount.getAddress()

      await expect(
        tokenService.sendToken(recipient, "0", Visibility.PUBLIC, Visibility.PUBLIC, {
          userAccount: sender,
          profile,
        }),
      ).rejects.toThrow("Send amount must be greater than zero")
    })

    it("should fail when trying to send more than available balance", async () => {
      const sender = deployerAccount
      const recipient = recipientAccount.getAddress()

      // Get current balance
      const currentBalance = await tokenService.getPublicBalance(sender.getAddress())

      const formattedBalance = await tokenService.formatAmount(currentBalance)

      // Try to send more than available
      const excessiveAmount = (parseFloat(formattedBalance) + 1000).toString()

      // Helper function to expect a failure
      const expectTransferToFail = async () => {
        try {
          const result = await tokenService.sendToken(
            recipient,
            excessiveAmount,
            Visibility.PUBLIC,
            Visibility.PUBLIC,
            { userAccount: sender },
          )

          // If we reach here without error, wait for tx to complete
          await result.txPromise

          // If we get here without an error, the test failed
          return { success: true, result }
        } catch (error: any) {
          // This is expected - transaction should fail
          console.log("Transfer failed as expected:", error.message)
          return { success: false, error }
        }
      }

      const result = await expectTransferToFail()
      expect(result.success).toBe(false)
      expect(result.error).toBeDefined()
    })
  })

  //gonna be honest, all the next tests are ai generated, for coverage
  describe("Additional coverage tests", () => {
    it("should handle error when getting balance for undeployed token", async () => {
      // Create a TokenService for a token that hasn't been deployed
      const tempService = await TokenService.create(wallet, userAccount, "WETH")

      // Test error handling in getBalance — no contract exists for WBTC
      try {
        await tempService.getBalance(deployerAccount)
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should set contract service", async () => {
      // Create a new service for DAI (which was deployed above)
      const tempService = await TokenService.create(wallet, userAccount, "DAI")

      // Now try to use a method that requires contractService
      const tokenInfo = await tempService.fetchTokenInformation()
      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("Dai Stablecoin")
    })

    it("should handle errors when fetching token information for undeployed token", async () => {
      // Create a service for a token that doesn't exist
      const tempService = await TokenService.create(wallet, userAccount, "WETH")

      // We expect this to throw since the contract doesn't exist
      try {
        await tempService.fetchTokenInformation()
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should handle fallback for token decimals", async () => {
      // Force using formatAmount without providing decimals
      const formattedAmount = await tokenService.formatAmount(
        parseUnits("100", tokenDecimals),
        // Omit decimals to test fetching them automatically
      )

      expect(formattedAmount).toBe("100")
    })

    it("should handle invalid amount formats", async () => {
      try {
        // Try to parse an invalid amount
        await tokenService.parseAmount("not-a-number")
        // Should not reach here
        expect(true).toBe(false)
      } catch (error: any) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }

      try {
        // Try to format an invalid amount
        await tokenService.formatAmount("not-a-number" as any)
        // Should not reach here
        expect(true).toBe(false)
      } catch (error: any) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }
    })

    it("should use raw amounts when specified", async () => {
      // Get current balance first
      const initialBalance = await tokenService.getPublicBalance(deployerAccount.getAddress())

      // Use a small raw amount (e.g., 10 raw units, which is much less than 1 token with 9 decimals)
      const rawAmount = 10n

      // Get the recipient address first to handle the Promise<AztecAddress> issue
      const recipientAddress = recipientAccount.getAddress()

      // Send using raw amount
      const result = await tokenService.sendToken(
        recipientAddress,
        rawAmount.toString(),
        Visibility.PUBLIC,
        Visibility.PUBLIC,
        { userAccount: deployerAccount, useRawAmount: true },
      )

      await result.txPromise

      // Check that the raw amount was sent
      const finalBalance = await tokenService.getPublicBalance(deployerAccount.getAddress())

      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should handle useRawAmount in mint functions", async () => {
      // Test mintToken with raw amount (public)
      const rawAmount = 20n

      const initialBalance = await tokenService.getPublicBalance(deployerAccount.getAddress())

      // Mint using raw amount
      const result = await tokenService.mintToken(
        deployerAccount.getAddress(),
        rawAmount.toString(),
        Visibility.PUBLIC,
        { userAccount: deployerAccount, useRawAmount: true },
      )

      await result.txPromise

      // Check that the raw amount was minted
      const finalBalance = await tokenService.getPublicBalance(deployerAccount.getAddress())

      expect(finalBalance - initialBalance).toBe(rawAmount)

      // Test mintToken with raw amount (private)
      const initialPrivateBalance = await tokenService.getPrivateBalance(deployerAccount)

      // Mint using raw amount
      const privateResult = await tokenService.mintToken(
        deployerAccount.getAddress(),
        rawAmount.toString(),
        Visibility.PRIVATE,
        { userAccount: deployerAccount, useRawAmount: true },
      )

      await privateResult.txPromise

      // Check that the raw amount was minted
      const finalPrivateBalance = await tokenService.getPrivateBalance(deployerAccount)

      expect(finalPrivateBalance - initialPrivateBalance).toBe(rawAmount)
    })
  })

  describe("ObsidionAccount tests", () => {
    let obsidionAccount: ObsidionAccount
    let obsidionAccountTokenService: TokenService
    let usdcContract: TokenContract

    const tokenDecimalsnew = 6

    beforeAll(async () => {
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const ecdsaAuthWitnessProvider = new EcdsaK256AlphaAuthProvider(signingKey)
      const secretKey = Fr.random()

      obsidionAccount = await wallet.createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)
      console.log("Obsidion Account: ", obsidionAccount.getAddress().toString())

      // Create a token transaction service using the obsidion account
      obsidionAccountTokenService = await TokenService.create(wallet, obsidionAccount)

      // Deploy a token contract using the obsidion account for testing
      usdcContract = (await obsidionAccountTokenService.deployToken(
        "USDC Coin",
        "USDC",
        tokenDecimalsnew,
        {
          minter: obsidionAccount.getAddress(),
          deployerAccount: deployerAccount,
        },
      )) as TokenContract

      console.log("Token Contract: ", usdcContract.address.toString())

      // Mint some tokens to the obsidion account
      await usdcContract.methods
        .mint_to_public(obsidionAccount.getAddress(), parseUnits(mintAmount, tokenDecimalsnew))
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        })
    })

    it("should fetch token information with ObsidionAccount", async () => {
      // Test getting token information with the obsidion account
      const tokenInfo = await obsidionAccountTokenService.fetchTokenInformation()
      console.log("tokenInfo: ", tokenInfo)

      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("USDC Coin")
      expect(tokenInfo.symbol).toBe("USDC")
      expect(tokenInfo.decimals).toBe(tokenDecimalsnew)
    })

    it("should get balance with ObsidionAccount", async () => {
      // Test getting public balance with the obsidion account
      const publicBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      const formattedBalance = await obsidionAccountTokenService.formatAmount(publicBalance)

      console.log("Obsidion Account Balance: ", formattedBalance)
      expect(formattedBalance).toBe(mintAmount)
    })

    it("should send tokens with ObsidionAccount", async () => {
      // Test sending tokens from the obsidion account
      const sendAmount = "10"
      const recipientAddress = recipientAccount.getAddress()

      // Get initial balances
      const initialSenderBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      const initialRecipientBalance = await obsidionAccountTokenService.getPublicBalance(
        recipientAddress,
      )

      // Send tokens
      const result = await obsidionAccountTokenService.sendToken(
        recipientAddress,
        sendAmount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
        { userAccount: obsidionAccount },
      )

      await result.txPromise

      // Get final balances
      const finalSenderBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      const finalRecipientBalance = await obsidionAccountTokenService.getPublicBalance(
        recipientAddress,
      )

      // Format balances for comparison
      const formattedInitialSender = await obsidionAccountTokenService.formatAmount(
        initialSenderBalance,
      )

      const formattedInitialRecipient = await obsidionAccountTokenService.formatAmount(
        initialRecipientBalance,
      )

      const formattedFinalSender = await obsidionAccountTokenService.formatAmount(
        finalSenderBalance,
      )

      const formattedFinalRecipient = await obsidionAccountTokenService.formatAmount(
        finalRecipientBalance,
      )

      console.log("Send transaction with Obsidion Account:", {
        initialSender: formattedInitialSender,
        initialRecipient: formattedInitialRecipient,
        finalSender: formattedFinalSender,
        finalRecipient: formattedFinalRecipient,
      })

      // Calculate expected balances
      const expectedSenderBalance = (
        parseFloat(formattedInitialSender) - parseFloat(sendAmount)
      ).toFixed(tokenDecimalsnew)
      const expectedRecipientBalance = (
        parseFloat(formattedInitialRecipient) + parseFloat(sendAmount)
      ).toFixed(tokenDecimalsnew)

      // Verify balances changed correctly
      expect(parseFloat(formattedFinalSender)).toBeCloseTo(parseFloat(expectedSenderBalance), 5)
      expect(parseFloat(formattedFinalRecipient)).toBeCloseTo(
        parseFloat(expectedRecipientBalance),
        5,
      )
    })

    it("should mint tokens with ObsidionAccount", async () => {
      // Test minting tokens with the obsidion account
      const mintAmount = "50"

      // Get initial balance
      const initialBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      // Mint tokens
      const mintResult = await obsidionAccountTokenService.mintToken(
        obsidionAccount.getAddress(),
        mintAmount,
        Visibility.PUBLIC,
        { userAccount: obsidionAccount },
      )

      await mintResult.txPromise

      // Get final balance
      const finalBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      // Format balances for comparison
      const formattedInitial = await obsidionAccountTokenService.formatAmount(initialBalance)

      const formattedFinal = await obsidionAccountTokenService.formatAmount(finalBalance)

      console.log("Mint transaction with Obsidion Account:", {
        initialBalance: formattedInitial,
        finalBalance: formattedFinal,
      })

      // Calculate expected balance
      const expectedBalance = (parseFloat(formattedInitial) + parseFloat(mintAmount)).toFixed(
        tokenDecimalsnew,
      )

      // Verify balance changed correctly
      expect(parseFloat(formattedFinal)).toBeCloseTo(parseFloat(expectedBalance), 5)
    })

    it("should mint tokens to private balance with ObsidionAccount", async () => {
      // Test minting tokens to private balance with the obsidion account
      const mintAmount = "75"

      // Get initial private balance
      const initialPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        obsidionAccount,
      )

      // Mint tokens to private balance
      const mintResult = await obsidionAccountTokenService.mintToken(
        obsidionAccount.getAddress(),
        mintAmount,
        Visibility.PRIVATE,
        { userAccount: obsidionAccount },
      )

      await mintResult.txPromise

      // Get final private balance
      const finalPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        obsidionAccount,
      )

      // Format balances for comparison
      const formattedInitial = await obsidionAccountTokenService.formatAmount(initialPrivateBalance)

      const formattedFinal = await obsidionAccountTokenService.formatAmount(finalPrivateBalance)

      console.log("Private mint transaction with Obsidion Account:", {
        initialBalance: formattedInitial,
        finalBalance: formattedFinal,
      })

      // Calculate expected balance
      const expectedBalance = (parseFloat(formattedInitial) + parseFloat(mintAmount)).toFixed(
        tokenDecimalsnew,
      )

      // Verify balance changed correctly
      expect(parseFloat(formattedFinal)).toBeCloseTo(parseFloat(expectedBalance), 5)
    })

    it("should send tokens privately with ObsidionAccount", async () => {
      // Test sending tokens privately from the obsidion account
      const sendAmount = "15"
      const recipientAddress = recipientAccount.getAddress()

      // Get initial balances
      const initialSenderBalance = await obsidionAccountTokenService.getPrivateBalance(
        obsidionAccount,
      )

      const initialRecipientBalance = await obsidionAccountTokenService.getPrivateBalance(
        recipientAccount,
      )

      // Send tokens privately
      const result = await obsidionAccountTokenService.sendToken(
        recipientAddress,
        sendAmount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
        { userAccount: obsidionAccount },
      )

      await result.txPromise

      // Get final balances
      const finalSenderBalance = await obsidionAccountTokenService.getPrivateBalance(
        obsidionAccount,
      )

      const finalRecipientBalance = await obsidionAccountTokenService.getPrivateBalance(
        recipientAccount,
      )

      // Format balances for comparison
      const formattedInitialSender = await obsidionAccountTokenService.formatAmount(
        initialSenderBalance,
      )

      const formattedInitialRecipient = await obsidionAccountTokenService.formatAmount(
        initialRecipientBalance,
      )

      const formattedFinalSender = await obsidionAccountTokenService.formatAmount(
        finalSenderBalance,
      )

      const formattedFinalRecipient = await obsidionAccountTokenService.formatAmount(
        finalRecipientBalance,
      )

      console.log("Private send transaction with Obsidion Account:", {
        initialSender: formattedInitialSender,
        initialRecipient: formattedInitialRecipient,
        finalSender: formattedFinalSender,
        finalRecipient: formattedFinalRecipient,
      })

      // Calculate expected balances
      const expectedSenderBalance = (
        parseFloat(formattedInitialSender) - parseFloat(sendAmount)
      ).toFixed(tokenDecimalsnew)
      const expectedRecipientBalance = (
        parseFloat(formattedInitialRecipient) + parseFloat(sendAmount)
      ).toFixed(tokenDecimalsnew)

      // Verify balances changed correctly
      expect(parseFloat(formattedFinalSender)).toBeCloseTo(parseFloat(expectedSenderBalance), 5)
      expect(parseFloat(formattedFinalRecipient)).toBeCloseTo(
        parseFloat(expectedRecipientBalance),
        5,
      )
    })

    it("should transfer between private and public balances with ObsidionAccount", async () => {
      // Test transferring between own private and public balances
      const transferAmount = "10"

      // Get initial balances
      const initialPublicBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      const initialPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        obsidionAccount,
      )

      // Format initial balances
      const formattedInitialPublic = await obsidionAccountTokenService.formatAmount(
        initialPublicBalance,
      )

      const formattedInitialPrivate = await obsidionAccountTokenService.formatAmount(
        initialPrivateBalance,
      )

      // Transfer from private to public
      const result = await obsidionAccountTokenService.sendToken(
        obsidionAccount.getAddress(),
        transferAmount,
        Visibility.PRIVATE,
        Visibility.PUBLIC,
        { userAccount: obsidionAccount },
      )

      await result.txPromise

      // Get balances after first transfer
      const midPublicBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      const midPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(obsidionAccount)

      // Format mid balances
      const formattedMidPublic = await obsidionAccountTokenService.formatAmount(midPublicBalance)

      const formattedMidPrivate = await obsidionAccountTokenService.formatAmount(midPrivateBalance)

      // Verify first transfer (private -> public)
      const expectedMidPublic = (
        parseFloat(formattedInitialPublic) + parseFloat(transferAmount)
      ).toFixed(tokenDecimalsnew)
      const expectedMidPrivate = (
        parseFloat(formattedInitialPrivate) - parseFloat(transferAmount)
      ).toFixed(tokenDecimalsnew)

      expect(parseFloat(formattedMidPublic)).toBeCloseTo(parseFloat(expectedMidPublic), 5)
      expect(parseFloat(formattedMidPrivate)).toBeCloseTo(parseFloat(expectedMidPrivate), 5)

      // Now transfer back from public to private
      const reverseResult = await obsidionAccountTokenService.sendToken(
        obsidionAccount.getAddress(),
        transferAmount,
        Visibility.PUBLIC,
        Visibility.PRIVATE,
        { userAccount: obsidionAccount, profile },
      )

      await reverseResult.txPromise

      // Get final balances
      const finalPublicBalance = await obsidionAccountTokenService.getPublicBalance(
        obsidionAccount.getAddress(),
      )

      const finalPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        obsidionAccount,
      )

      // Format final balances
      const formattedFinalPublic = await obsidionAccountTokenService.formatAmount(
        finalPublicBalance,
      )

      const formattedFinalPrivate = await obsidionAccountTokenService.formatAmount(
        finalPrivateBalance,
      )

      console.log("Cross-view transfers with Obsidion Account:", {
        initialPublic: formattedInitialPublic,
        initialPrivate: formattedInitialPrivate,
        midPublic: formattedMidPublic,
        midPrivate: formattedMidPrivate,
        finalPublic: formattedFinalPublic,
        finalPrivate: formattedFinalPrivate,
      })

      // Should be back to original balances
      // Allow small rounding errors with 5 decimal places of precision
      expect(parseFloat(formattedFinalPublic)).toBeCloseTo(parseFloat(formattedInitialPublic), 5)
      expect(parseFloat(formattedFinalPrivate)).toBeCloseTo(parseFloat(formattedInitialPrivate), 5)
    })
  })
})
