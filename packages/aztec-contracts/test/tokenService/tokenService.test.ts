import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { formatUnits, parseUnits } from "viem"
import {
  EcdsaKAuthenticator,
  ObsidionAccountWithSecretKey,
  EcdsaK256ModuleContract,
  TokenContract,
  ContractService,
  ObsidionAccountService,
  Token,
  TokenService,
  Visibility,
} from "../../src/index.js"
import { getContractService, getSponsoredFeePaymentMethod } from "../utils"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { AztecWallet } from "../../src/wallet.js"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"

describe("TokenService", () => {
  let node: AztecNode
  let aztecWallet: AztecWallet
  let contractService: ContractService
  let tokenService: TokenService
  let paymentMethod: SponsoredFeePaymentMethod

  let userAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let recipientAccount: AccountWithSecretKey

  let tokenContract: TokenContract
  let token: Token
  let tokenDecimals: number
  let options: SendInteractionOptions

  const SANDBOX_URL = "http://localhost:8080"
  const mintAmount = "1000"
  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    node = createAztecNodeClient(SANDBOX_URL)

    aztecWallet = await AztecWallet.create(node)
    const accountData = await getInitialTestAccountsData()
    userAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    deployerAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[1].secret, accountData[1].salt)
    ).getAccount()

    recipientAccount = await (
      await aztecWallet.createSchnorrAccount(accountData[2].secret, accountData[2].salt)
    ).getAccount()

    contractService = getContractService(aztecWallet.pxe, node)

    //new token transaction service
    tokenService = await TokenService.create(aztecWallet, userAccount)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
    })

    paymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

    options = {
      from: deployerAccount.getAddress(),
      fee: {
        gasSettings,
        paymentMethod,
      },
    }
  })

  it("should deploy a token", async () => {
    const decimals = 9
    const deployed = await tokenService.deployToken(
      "Dai Stablecoin",
      "DAI",
      decimals,
      deployerAccount.getAddress(),
      deployerAccount,
      options,
    )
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

    const testToken = {
      address: tokenContract.address.toString(),
      name: tokenName,
      symbol: tokenSymbol,
      decimals: tokenDecimals,
    }

    token = testToken

    const tokenInfo = await tokenService.fetchTokenInformation(testToken)
    console.log(tokenInfo)
    expect(tokenInfo.name).toBe(tokenName)
    expect(tokenInfo.symbol).toBe(tokenSymbol)
    expect(tokenInfo.decimals).toBe(9)
  })

  it("should get weth token price", async () => {
    const ethTokenPrice = await tokenService.getTokenPrice(["WETH"])
    console.log("wethTokenPrice: ", ethTokenPrice)
    expect(ethTokenPrice).toBeDefined()
  })

  it("should mint tokens", async () => {
    const minted = await tokenService.mintTokensPublic(
      tokenContract.address,
      mintAmount,
      deployerAccount.getAddress(),
      deployerAccount,
      options,
    )

    await minted.txPromise
    console.log("minted public: ", minted)
    expect(minted).toBeDefined()
    expect(minted.txHash).toBeDefined()
    // Wait for the transaction to complete to get the full result with humanReadableAmount
    const mintedResult = await minted.txPromise
    expect(mintedResult.humanReadableAmount).toBe(mintAmount)

    const mintedPrivate = await tokenService.mintTokensPrivate(
      tokenContract.address,
      mintAmount,
      deployerAccount.getAddress(),
      deployerAccount,
      options,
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
    const publicBalance = await tokenService.getPublicBalance(
      tokenContract.address,
      deployerAccount.getAddress(),
    )
    const formattedPublicBalance = await tokenService.formatAmount(
      publicBalance,
      tokenContract.address,
    )
    console.log("Raw public balance: ", publicBalance.toString())
    console.log("Formatted public balance: ", formattedPublicBalance)
    expect(publicBalance).toBeDefined()
    expect(formattedPublicBalance).toBe(mintAmount)

    // Test private balance
    const privateBalance = await tokenService.getPrivateBalance(
      tokenContract.address,
      deployerAccount.getAddress(),
    )
    const formattedPrivateBalance = await tokenService.formatAmount(
      privateBalance,
      tokenContract.address,
    )
    console.log("Raw private balance: ", privateBalance.toString())
    console.log("Formatted private balance: ", formattedPrivateBalance)
    expect(privateBalance).toBeDefined()
    expect(formattedPrivateBalance).toBe(mintAmount)

    // Test getting both balances
    const bothBalances = await tokenService.getBalancesForAddress(
      tokenContract.address,
      deployerAccount.getAddress(),
    )
    const formattedPublic = await tokenService.formatAmount(
      bothBalances.publicBalance,
      tokenContract.address,
    )
    const formattedPrivate = await tokenService.formatAmount(
      bothBalances.privateBalance,
      tokenContract.address,
    )
    console.log("Both balances: ", {
      public: {
        raw: bothBalances.publicBalance.toString(),
        formatted: formattedPublic,
      },
      private: {
        raw: bothBalances.privateBalance.toString(),
        formatted: formattedPrivate,
      },
    })
    expect(bothBalances.publicBalance).toBeDefined()
    expect(bothBalances.privateBalance).toBeDefined()
    expect(formattedPublic).toBe(mintAmount)
    expect(formattedPrivate).toBe(mintAmount)
  })

  describe("Token transfers", () => {
    // Helper function to verify transfers with exact amounts
    async function verifyTransfer(
      fromWallet: AccountWithSecretKey,
      to: AztecAddress,
      token: Token,
      amount: string,
      sourceView: Visibility,
      destinationView: Visibility,
    ) {
      // Get initial balances
      const fromInitialSourceBalance =
        sourceView === "public"
          ? await tokenService.getPublicBalance(tokenContract.address, fromWallet.getAddress())
          : await tokenService.getPrivateBalance(tokenContract.address, fromWallet.getAddress())

      const toInitialDestBalance =
        destinationView === "public"
          ? await tokenService.getPublicBalance(tokenContract.address, to)
          : await tokenService.getPrivateBalance(tokenContract.address, to)

      // Format balances for human-readable output
      const formattedFromInitial = await tokenService.formatAmount(
        fromInitialSourceBalance,
        tokenContract.address,
      )
      const formattedToInitial = await tokenService.formatAmount(
        toInitialDestBalance,
        tokenContract.address,
      )

      console.log(
        `Initial balances for ${sourceView} to ${destinationView} transfer of ${amount}:`,
        {
          from: formattedFromInitial,
          to: formattedToInitial,
        },
      )

      // Perform transfer
      const result = await tokenService.sendToken(
        token,
        to,
        amount,
        sourceView,
        destinationView,
        fromWallet,
        {
          ...options,
          from: fromWallet.getAddress(),
        },
      )

      // Wait for completion
      await result.txPromise

      // Get final balances
      const fromFinalSourceBalance =
        sourceView === "public"
          ? await tokenService.getPublicBalance(tokenContract.address, fromWallet.getAddress())
          : await tokenService.getPrivateBalance(tokenContract.address, fromWallet.getAddress())

      const toFinalDestBalance =
        destinationView === "public"
          ? await tokenService.getPublicBalance(tokenContract.address, to)
          : await tokenService.getPrivateBalance(tokenContract.address, to)

      // Format final balances
      const formattedFromFinal = await tokenService.formatAmount(
        fromFinalSourceBalance,
        tokenContract.address,
      )
      const formattedToFinal = await tokenService.formatAmount(
        toFinalDestBalance,
        tokenContract.address,
      )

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
        recipientAccount.getAddress(),
        token,
        smallTransferAmount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )

      // Test medium amount
      await verifyTransfer(
        deployerAccount,
        recipientAccount.getAddress(),
        token,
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
        recipientAccount.getAddress(),
        token,
        smallTransferAmount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )

      // Test medium amount
      await verifyTransfer(
        deployerAccount,
        recipientAccount.getAddress(),
        token,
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
        recipientAccount.getAddress(),
        token,
        smallTransferAmount,
        Visibility.PUBLIC,
        Visibility.PRIVATE,
      )

      // Private to public
      await verifyTransfer(
        deployerAccount,
        recipientAccount.getAddress(),
        token,
        smallTransferAmount,
        Visibility.PRIVATE,
        Visibility.PUBLIC,
      )
    })

    // Test round trip transfer
    it("should correctly handle round-trip transfers", async () => {
      const amount = mediumTransferAmount

      // First transfer from deployer to recipient (public)
      await verifyTransfer(
        deployerAccount,
        recipientAccount.getAddress(),
        token,
        amount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )

      // Then transfer back from recipient to deployer (public)
      await verifyTransfer(
        recipientAccount,
        deployerAccount.getAddress(),
        token,
        amount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
      )

      // Repeat for private balances
      await verifyTransfer(
        deployerAccount,
        recipientAccount.getAddress(),
        token,
        amount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
      )

      await verifyTransfer(
        recipientAccount,
        deployerAccount.getAddress(),
        token,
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
      const publicBalanceBefore = await tokenService.getPublicBalance(
        tokenContract.address,
        sender.getAddress(),
      )

      const privateBalanceBefore = await tokenService.getPrivateBalance(
        tokenContract.address,
        sender.getAddress(),
      )

      const formattedPublicBefore = await tokenService.formatAmount(
        publicBalanceBefore,
        tokenContract.address,
      )

      const formattedPrivateBefore = await tokenService.formatAmount(
        privateBalanceBefore,
        tokenContract.address,
      )

      console.log("Self-transfer initial balances:", {
        public: formattedPublicBefore,
        private: formattedPrivateBefore,
      })

      // Perform transfer to self (public to private)
      const result = await tokenService.sendToken(
        token,
        recipient,
        amount,
        Visibility.PUBLIC,
        Visibility.PRIVATE,
        sender,
        options,
      )

      await result.txPromise

      // Check final balances
      const publicBalanceAfter = await tokenService.getPublicBalance(
        tokenContract.address,
        sender.getAddress(),
      )

      const privateBalanceAfter = await tokenService.getPrivateBalance(
        tokenContract.address,
        sender.getAddress(),
      )

      const formattedPublicAfter = await tokenService.formatAmount(
        publicBalanceAfter,
        tokenContract.address,
      )

      const formattedPrivateAfter = await tokenService.formatAmount(
        privateBalanceAfter,
        tokenContract.address,
      )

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
        tokenService.sendToken(
          token,
          recipient,
          "0",
          Visibility.PUBLIC,
          Visibility.PUBLIC,
          sender,
          options,
        ),
      ).rejects.toThrow("Send amount must be greater than zero")
    })

    it("should fail when trying to send more than available balance", async () => {
      const sender = deployerAccount
      const recipient = recipientAccount.getAddress()

      // Get current balance
      const currentBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        sender.getAddress(),
      )

      const formattedBalance = await tokenService.formatAmount(
        currentBalance,
        tokenContract.address,
      )

      // Try to send more than available
      const excessiveAmount = (parseFloat(formattedBalance) + 1000).toString()

      // Helper function to expect a failure
      const expectTransferToFail = async () => {
        try {
          const result = await tokenService.sendToken(
            token,
            recipient,
            excessiveAmount,
            Visibility.PUBLIC,
            Visibility.PUBLIC,
            sender,
            options,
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
    it("should handle error when getting balances for invalid token", async () => {
      // Create a new TokenService without initializing contractService
      const tempService = await TokenService.create(aztecWallet, userAccount)

      // Test error handling in getBalances
      const nonExistentAddress = await AztecAddress.random()
      try {
        await tempService.getBalances(
          [
            {
              address: nonExistentAddress.toString(),
              name: "Non Existent Token",
              symbol: "NEX",
              decimals: 18,
            },
          ],
          deployerAccount,
        )
        // We should not reach here
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should set contract service", async () => {
      // Create a new service without contractService)
      const tempService = await TokenService.create(aztecWallet, userAccount)

      // Now try to use a method that requires contractService
      const tokenInfo = await tempService.fetchTokenInformation(tokenContract.address.toString())
      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("Dai Stablecoin")
    })

    it("should handle errors when fetching token information", async () => {
      // Test with a random address that won't have a contract
      const randomAddress = await AztecAddress.random()

      // We expect this to throw since the contract doesn't exist
      try {
        await tokenService.fetchTokenInformation(randomAddress.toString())
        // Should not reach here
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should handle fallback for token decimals", async () => {
      // Force using formatAmount without providing decimals
      const formattedAmount = await tokenService.formatAmount(
        parseUnits("100", tokenDecimals),
        tokenContract.address,
        // Omit decimals to test fetching them automatically
      )

      expect(formattedAmount).toBe("100")
    })

    it("should handle invalid amount formats", async () => {
      try {
        // Try to parse an invalid amount
        await tokenService.parseAmount("not-a-number", tokenContract.address, tokenDecimals)
        // Should not reach here
        expect(true).toBe(false)
      } catch (error: any) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }

      try {
        // Try to format an invalid amount
        await tokenService.formatAmount("not-a-number" as any, tokenContract.address, tokenDecimals)
        // Should not reach here
        expect(true).toBe(false)
      } catch (error: any) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }
    })

    it("should use raw amounts when specified", async () => {
      // Get current balance first
      const initialBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerAccount.getAddress(),
      )

      // Use a small raw amount (e.g., 10 raw units, which is much less than 1 token with 9 decimals)
      const rawAmount = 10n

      // Get the recipient address first to handle the Promise<AztecAddress> issue
      const recipientAddress = recipientAccount.getAddress()

      // Send using raw amount
      const result = await tokenService.sendToken(
        token,
        recipientAddress,
        rawAmount.toString(),
        Visibility.PUBLIC,
        Visibility.PUBLIC,
        deployerAccount,
        options,
        true, // use raw amount
      )

      await result.txPromise

      // Check that the raw amount was sent
      const finalBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerAccount.getAddress(),
      )

      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should handle useRawAmount in mint functions", async () => {
      // Test mintTokensPublic with raw amount
      const rawAmount = 20n

      const initialBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerAccount.getAddress(),
      )

      // Mint using raw amount
      const result = await tokenService.mintTokensPublic(
        tokenContract.address,
        rawAmount.toString(),
        deployerAccount.getAddress(),
        deployerAccount,
        options,
        true, // use raw amount
      )

      await result.txPromise

      // Check that the raw amount was minted
      const finalBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerAccount.getAddress(),
      )

      expect(finalBalance - initialBalance).toBe(rawAmount)

      // Test mintTokensPrivate with raw amount
      const initialPrivateBalance = await tokenService.getPrivateBalance(
        tokenContract.address,
        deployerAccount.getAddress(),
      )

      // Mint using raw amount
      const privateResult = await tokenService.mintTokensPrivate(
        tokenContract.address,
        rawAmount.toString(),
        deployerAccount.getAddress(),
        deployerAccount,
        options,
        true, // use raw amount
      )

      await privateResult.txPromise

      // Check that the raw amount was minted
      const finalPrivateBalance = await tokenService.getPrivateBalance(
        tokenContract.address,
        deployerAccount.getAddress(),
      )

      expect(finalPrivateBalance - initialPrivateBalance).toBe(rawAmount)
    })
  })

  describe("ObsidionAccountWithSecretKey tests", () => {
    let obsidionAccount: ObsidionAccountWithSecretKey
    let obsidionAccountTokenService: TokenService
    let usdcContract: TokenContract
    let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
    let obsidionPaymentMethod: SponsoredFeePaymentMethod
    const tokenDecimalsnew = 6

    beforeAll(async () => {
      // Get the payment method for obsidion tests
      obsidionPaymentMethod = await getSponsoredFeePaymentMethod(aztecWallet.pxe)

      const preartifact = await import(
        "../../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)

      // Deploy the authenticator contract first
      ecdsaAuthenticatorContract = (
        await EcdsaK256ModuleContract.deploy(aztecWallet, artifact)
          .send({
            from: deployerAccount.getAddress(),
            fee: { paymentMethod: obsidionPaymentMethod },
          })
          .wait()
      ).contract

      console.log("ECDSA Authenticator: ", ecdsaAuthenticatorContract.address.toString())

      // Create a random signing key
      const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

      // Create the authenticator provider
      const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
        ecdsaAuthenticatorContract.address,
        ecdsaSigningKey,
      )

      // Create a random secret key and salt
      const secretKey = Fr.random()

      const salt = await ecdsaAuthWitnessProvider.getSalt()

      // Create the obsidion account wallet
      // obsidionAccountService = new ObsidionAccountService(aztecWallet)
      obsidionAccount = await aztecWallet.createObsidionAccount(
        secretKey,
        ecdsaAuthWitnessProvider,
        { salt },
      )

      const gasSettings = GasSettings.default({
        maxFeesPerGas: await aztecWallet.node.getCurrentBaseFees(),
      })
      options = {
        from: obsidionAccount.getAddress(),
        fee: {
          gasSettings,
          paymentMethod: obsidionPaymentMethod,
        },
      }

      console.log("Obsidion Account: ", obsidionAccount.getAddress().toString())

      // Create a token transaction service using the obsidion account
      obsidionAccountTokenService = await TokenService.create(aztecWallet, obsidionAccount)

      // Deploy a token contract using the obsidion account for testing
      usdcContract = (await tokenService.deployToken(
        "USDC Coin",
        "USDC",
        tokenDecimalsnew,
        obsidionAccount.getAddress(),
        obsidionAccount,
        options,
      )) as TokenContract

      token = {
        address: usdcContract.address.toString(),
        name: "USDC Coin",
        symbol: "USDC",
        decimals: tokenDecimalsnew,
      }

      console.log("Token Contract: ", usdcContract.address.toString())

      // Mint some tokens to the obsidion account
      await usdcContract
        .withWallet(aztecWallet)
        .methods.mint_to_public(
          obsidionAccount.getAddress(),
          parseUnits(mintAmount, tokenDecimalsnew),
        )
        .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: obsidionPaymentMethod } })
        .wait()
    })

    it("should fetch token information with ObsidionAccountWithSecretKey", async () => {
      // Test getting token information with the obsidion account
      const tokenInfo = await obsidionAccountTokenService.fetchTokenInformation(
        usdcContract.address.toString(),
      )
      console.log("tokenInfo: ", tokenInfo)

      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("USDC Coin")
      expect(tokenInfo.symbol).toBe("USDC")
      expect(tokenInfo.decimals).toBe(tokenDecimalsnew)
    })

    it("should get balance with ObsidionAccountWithSecretKey", async () => {
      // Test getting public balance with the obsidion account
      const publicBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const formattedBalance = await obsidionAccountTokenService.formatAmount(
        publicBalance,
        usdcContract.address,
      )

      console.log("Obsidion Account Balance: ", formattedBalance)
      expect(formattedBalance).toBe(mintAmount)
    })

    it("should send tokens with ObsidionAccountWithSecretKey", async () => {
      // Test sending tokens from the obsidion account
      const sendAmount = "10"
      const recipientAddress = recipientAccount.getAddress()

      // Get initial balances
      const initialSenderBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const initialRecipientBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        recipientAddress,
      )

      // Send tokens
      const result = await obsidionAccountTokenService.sendToken(
        token,
        recipientAddress,
        sendAmount,
        Visibility.PUBLIC,
        Visibility.PUBLIC,
        obsidionAccount,
        options,
      )

      await result.txPromise

      // Get final balances
      const finalSenderBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const finalRecipientBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        recipientAddress,
      )

      // Format balances for comparison
      const formattedInitialSender = await obsidionAccountTokenService.formatAmount(
        initialSenderBalance,
        usdcContract.address,
      )

      const formattedInitialRecipient = await obsidionAccountTokenService.formatAmount(
        initialRecipientBalance,
        usdcContract.address,
      )

      const formattedFinalSender = await obsidionAccountTokenService.formatAmount(
        finalSenderBalance,
        usdcContract.address,
      )

      const formattedFinalRecipient = await obsidionAccountTokenService.formatAmount(
        finalRecipientBalance,
        usdcContract.address,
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

    it("should mint tokens with ObsidionAccountWithSecretKey", async () => {
      // Test minting tokens with the obsidion account
      const mintAmount = "50"

      // Get initial balance
      const initialBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Mint tokens
      const mintResult = await obsidionAccountTokenService.mintTokensPublic(
        usdcContract.address,
        mintAmount,
        obsidionAccount.getAddress(),
        obsidionAccount,
        options,
      )

      await mintResult.txPromise

      // Get final balance
      const finalBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Format balances for comparison
      const formattedInitial = await obsidionAccountTokenService.formatAmount(
        initialBalance,
        usdcContract.address,
      )

      const formattedFinal = await obsidionAccountTokenService.formatAmount(
        finalBalance,
        usdcContract.address,
      )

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

    it("should mint tokens to private balance with ObsidionAccountWithSecretKey", async () => {
      // Test minting tokens to private balance with the obsidion account
      const mintAmount = "75"

      // Get initial private balance
      const initialPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Mint tokens to private balance
      const mintResult = await obsidionAccountTokenService.mintTokensPrivate(
        usdcContract.address,
        mintAmount,
        obsidionAccount.getAddress(),
        obsidionAccount,
        options,
      )

      await mintResult.txPromise

      // Get final private balance
      const finalPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Format balances for comparison
      const formattedInitial = await obsidionAccountTokenService.formatAmount(
        initialPrivateBalance,
        usdcContract.address,
      )

      const formattedFinal = await obsidionAccountTokenService.formatAmount(
        finalPrivateBalance,
        usdcContract.address,
      )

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

    it("should send tokens privately with ObsidionAccountWithSecretKey", async () => {
      // Test sending tokens privately from the obsidion account
      const sendAmount = "15"
      const recipientAddress = recipientAccount.getAddress()

      // Get initial balances
      const initialSenderBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const initialRecipientBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        recipientAddress,
      )

      // Send tokens privately
      const result = await obsidionAccountTokenService.sendToken(
        token,
        recipientAddress,
        sendAmount,
        Visibility.PRIVATE,
        Visibility.PRIVATE,
        obsidionAccount,
        options,
      )

      await result.txPromise

      // Get final balances
      const finalSenderBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const finalRecipientBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        recipientAddress,
      )

      // Format balances for comparison
      const formattedInitialSender = await obsidionAccountTokenService.formatAmount(
        initialSenderBalance,
        usdcContract.address,
      )

      const formattedInitialRecipient = await obsidionAccountTokenService.formatAmount(
        initialRecipientBalance,
        usdcContract.address,
      )

      const formattedFinalSender = await obsidionAccountTokenService.formatAmount(
        finalSenderBalance,
        usdcContract.address,
      )

      const formattedFinalRecipient = await obsidionAccountTokenService.formatAmount(
        finalRecipientBalance,
        usdcContract.address,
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

    it("should transfer between private and public balances with ObsidionAccountWithSecretKey", async () => {
      // Test transferring between own private and public balances
      const transferAmount = "10"

      // Get initial balances
      const initialPublicBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const initialPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Format initial balances
      const formattedInitialPublic = await obsidionAccountTokenService.formatAmount(
        initialPublicBalance,
        usdcContract.address,
      )

      const formattedInitialPrivate = await obsidionAccountTokenService.formatAmount(
        initialPrivateBalance,
        usdcContract.address,
      )

      // Transfer from private to public
      const result = await obsidionAccountTokenService.sendToken(
        token,
        obsidionAccount.getAddress(),
        transferAmount,
        Visibility.PRIVATE,
        Visibility.PUBLIC,
        obsidionAccount,
        options,
      )

      await result.txPromise

      // Get balances after first transfer
      const midPublicBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const midPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Format mid balances
      const formattedMidPublic = await obsidionAccountTokenService.formatAmount(
        midPublicBalance,
        usdcContract.address,
      )

      const formattedMidPrivate = await obsidionAccountTokenService.formatAmount(
        midPrivateBalance,
        usdcContract.address,
      )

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
        token,
        obsidionAccount.getAddress(),
        transferAmount,
        Visibility.PUBLIC,
        Visibility.PRIVATE,
        obsidionAccount,
        options,
      )

      await reverseResult.txPromise

      // Get final balances
      const finalPublicBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const finalPrivateBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      // Format final balances
      const formattedFinalPublic = await obsidionAccountTokenService.formatAmount(
        finalPublicBalance,
        usdcContract.address,
      )

      const formattedFinalPrivate = await obsidionAccountTokenService.formatAmount(
        finalPrivateBalance,
        usdcContract.address,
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

    it("should get both public and private balances with ObsidionAccountWithSecretKey", async () => {
      // Test getting both balances at once
      const bothBalances = await obsidionAccountTokenService.getBalancesForAddress(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const formattedPublic = await obsidionAccountTokenService.formatAmount(
        bothBalances.publicBalance,
        usdcContract.address,
      )

      const formattedPrivate = await obsidionAccountTokenService.formatAmount(
        bothBalances.privateBalance,
        usdcContract.address,
      )

      console.log("Obsidion account both balances:", {
        public: formattedPublic,
        private: formattedPrivate,
      })

      // Verify that both balances are returned
      expect(bothBalances.publicBalance).toBeDefined()
      expect(bothBalances.privateBalance).toBeDefined()

      // Verify that the balances match individual queries
      const publicBalance = await obsidionAccountTokenService.getPublicBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      const privateBalance = await obsidionAccountTokenService.getPrivateBalance(
        usdcContract.address,
        obsidionAccount.getAddress(),
      )

      expect(bothBalances.publicBalance).toBe(publicBalance)
      expect(bothBalances.privateBalance).toBe(privateBalance)
    })
  })
})
