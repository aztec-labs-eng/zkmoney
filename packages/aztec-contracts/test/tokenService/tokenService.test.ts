import { beforeAll, describe, expect, it } from "vitest"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  ContractArtifact,
  createPXEClient,
  loadContractArtifact,
  NoirCompiledContract,
  PXE,
  readFieldCompressedString,
  SendMethodOptions,
  Fr,
} from "@aztec/aztec.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { formatUnits, parseUnits } from "viem"
import { EcdsaKAuthenticator, ObsidionAccountWalletWithKey } from "../../src/obsidion"
import { EcdsaK256ModuleContract, TokenContract } from "../../src/artifacts"
import {
  ContractService,
  ObsidionAccountService,
  NodeContractServiceStorage,
  Token,
  TokenService,
} from "../../src/services"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import { createAztecNode } from "../helper"
import dotenv from "dotenv"
dotenv.config()

//command to start a pxe that is connected to testnet node
// aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

//also need to have a local pxe running
// aztec --start sandbox

//THIS JUST TESTS OUR USDC CONTRACT ARTIFACT WILL NEED TO ADD MORE TESTS FOR THE OTHER ONES

describe("TokenService", () => {
  let pxe: PXE
  let node: AztecNode
  let tokenService: TokenService
  let userWallet: AccountWalletWithSecretKey
  let deployerWallet: AccountWalletWithSecretKey
  let recipientWallet: AccountWalletWithSecretKey
  let tokenContract: TokenContract
  // let dripperContract: DripperContract
  let paymentMethod: SponsoredFeePaymentMethod
  let contractService: ContractService
  let options: SendMethodOptions
  let artifact: ContractArtifact
  let tokenDecimals: number
  let storage: NodeContractServiceStorage
  let token: Token
  const SANDBOX_URL = "http://localhost:8080"
  const tokenType = "USDC"
  // Use human-readable amounts
  const mintAmount = "1000"
  const transferAmount = "100"
  const smallTransferAmount = "25"
  const mediumTransferAmount = "50"

  beforeAll(async () => {
    pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)

    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"

    contractService = ContractService.getInstance(
      node,
      pxe,
      "sandbox",
      isLocalArtifact
        ? {
            useHardcodedArtifact: true,
            useLocalArtifactForToken: true,
          }
        : undefined,
    )

    userWallet = (await getDeployedTestAccountsWallets(pxe))[0]
    deployerWallet = (await getDeployedTestAccountsWallets(pxe))[1]
    // Use the third wallet as recipient
    recipientWallet = (await getDeployedTestAccountsWallets(pxe))[2]

    //new token transaction service
    tokenService = await TokenService.create(pxe, node, deployerWallet)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    options = {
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
      deployerWallet,
      deployerWallet.getAddress(),
      options,
    )
    tokenContract = deployed
    const tokenAddress = tokenContract.address
    console.log("tokenAddress: ", tokenAddress)
    expect(tokenAddress).toBeDefined()

    contractService.setContractAddress("DAI", tokenAddress)

    // Store token decimals for later use
    tokenDecimals = decimals
  })

  it("should get token information", async () => {
    //for baseline, lets query directly from the contract
    const pretokenName = await tokenContract.methods.name().simulate()
    const tokenName = readFieldCompressedString(pretokenName)
    const pretokenSymbol = await tokenContract.methods.symbol().simulate()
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

  it("should get eth token price", async () => {
    const ethTokenPrice = await tokenService.getTokenPrice(["ETH"])
    console.log("ethTokenPrice: ", ethTokenPrice)
    expect(ethTokenPrice).toBeDefined()
  })

  it("should mint tokens", async () => {
    const minted = await tokenService.mintTokensPublic(
      tokenContract.address,
      mintAmount,
      deployerWallet.getAddress(),
      deployerWallet,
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
      deployerWallet.getAddress(),
      deployerWallet,
      options,
    )
    await mintedPrivate.txPromise
    console.log("minted private: ", mintedPrivate)
    // Wait for the transaction to complete to get the full result with humanReadableAmount
    const mintedPrivateResult = await mintedPrivate.txPromise
    expect(mintedPrivateResult.humanReadableAmount).toBe(mintAmount)

    // Verify the balance after minting using raw contract calls
    const balance_public = await tokenContract.methods
      .balance_of_public(deployerWallet.getAddress())
      .simulate()
    console.log("Raw balance after minting: ", balance_public.toString())
    console.log("Human readable balance: ", formatUnits(balance_public, tokenDecimals))

    const rawMintAmount = parseUnits(mintAmount, tokenDecimals)
    expect(balance_public.toString()).toBe(rawMintAmount.toString())

    const balance_private = await tokenContract.methods
      .balance_of_private(deployerWallet.getAddress())
      .simulate()
    console.log("Private balance after minting: ", balance_private.toString())
    console.log("Human readable private balance: ", formatUnits(balance_private, tokenDecimals))
    expect(balance_private.toString()).toBe(rawMintAmount.toString())
  })

  it("should get token balances", async () => {
    // Test public balance
    const publicBalance = await tokenService.getPublicBalance(
      tokenContract.address,
      deployerWallet.getAddress(),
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
      deployerWallet.getAddress(),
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
      deployerWallet.getAddress(),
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
      fromWallet: AccountWalletWithSecretKey,
      to: AztecAddress,
      token: Token,
      amount: string,
      sourceView: "public" | "private",
      destinationView: "public" | "private",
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
        options,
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
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        smallTransferAmount,
        "public",
        "public",
      )

      // Test medium amount
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        mediumTransferAmount,
        "public",
        "public",
      )
    })

    // Test private-to-private transfer with different amounts
    it("should transfer exact amounts from private to private", async () => {
      // Test small amount
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        smallTransferAmount,
        "private",
        "private",
      )

      // Test medium amount
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        mediumTransferAmount,
        "private",
        "private",
      )
    })

    // Test cross-view transfers
    it("should transfer exact amounts between public and private views", async () => {
      // Public to private
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        smallTransferAmount,
        "public",
        "private",
      )

      // Private to public
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        smallTransferAmount,
        "private",
        "public",
      )
    })

    // Porco: below is commented out because it's not working
    // WHY: cuz token service's send token doesn't accept arbitry sender wallet anymore

    // Test round trip transfer
    it("should correctly handle round-trip transfers", async () => {
      const amount = mediumTransferAmount

      // First transfer from deployer to recipient (public)
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        amount,
        "public",
        "public",
      )

      // Then transfer back from recipient to deployer (public)
      await verifyTransfer(
        recipientWallet,
        deployerWallet.getAddress(),
        token,
        amount,
        "public",
        "public",
      )

      // Repeat for private balances
      await verifyTransfer(
        deployerWallet,
        recipientWallet.getAddress(),
        token,
        amount,
        "private",
        "private",
      )

      await verifyTransfer(
        recipientWallet,
        deployerWallet.getAddress(),
        token,
        amount,
        "private",
        "private",
      )
    })

    // Test transfer to self
    it("should correctly handle transfers to self", async () => {
      const sender = deployerWallet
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
        "public",
        "private",
        undefined,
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
      const sender = deployerWallet
      const recipient = recipientWallet.getAddress()

      await expect(
        tokenService.sendToken(token, recipient, "0", "public", "public", undefined, options),
      ).rejects.toThrow("Send amount must be greater than zero")
    })

    it("should fail when trying to send more than available balance", async () => {
      const sender = deployerWallet
      const recipient = recipientWallet.getAddress()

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
            "public",
            "public",
            undefined,
            options,
          )

          // If we reach here without error, wait for tx to complete
          await result.txPromise

          // If we get here without an error, the test failed
          return { success: true, result }
        } catch (error) {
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
      const tempService = await TokenService.create(pxe, node, userWallet)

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
          new AbortController().signal,
          deployerWallet,
        )
        // We should not reach here
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
      }
    })

    it("should set contract service", async () => {
      // Create a new service without contractService)
      const tempService = await TokenService.create(pxe, node, userWallet)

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
      } catch (error) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }

      try {
        // Try to format an invalid amount
        await tokenService.formatAmount("not-a-number" as any, tokenContract.address, tokenDecimals)
        // Should not reach here
        expect(true).toBe(false)
      } catch (error) {
        expect(error).toBeDefined()
        expect(error.message).toContain("Invalid amount format")
      }
    })

    it("should use raw amounts when specified", async () => {
      // Get current balance first
      const initialBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerWallet.getAddress(),
      )

      // Use a small raw amount (e.g., 10 raw units, which is much less than 1 token with 9 decimals)
      const rawAmount = 10n

      // Get the recipient address first to handle the Promise<AztecAddress> issue
      const recipientAddress = recipientWallet.getAddress()

      // Send using raw amount
      const result = await tokenService.sendToken(
        token,
        recipientAddress,
        rawAmount.toString(),
        "public",
        "public",
        undefined,
        options,
        true, // use raw amount
      )

      await result.txPromise

      // Check that the raw amount was sent
      const finalBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerWallet.getAddress(),
      )

      expect(initialBalance - finalBalance).toBe(rawAmount)
    })

    it("should handle useRawAmount in mint functions", async () => {
      // Test mintTokensPublic with raw amount
      const rawAmount = 20n

      const initialBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerWallet.getAddress(),
      )

      // Mint using raw amount
      const result = await tokenService.mintTokensPublic(
        tokenContract.address,
        rawAmount.toString(),
        deployerWallet.getAddress(),
        deployerWallet,
        options,
        true, // use raw amount
      )

      await result.txPromise

      // Check that the raw amount was minted
      const finalBalance = await tokenService.getPublicBalance(
        tokenContract.address,
        deployerWallet.getAddress(),
      )

      expect(finalBalance - initialBalance).toBe(rawAmount)

      // Test mintTokensPrivate with raw amount
      const initialPrivateBalance = await tokenService.getPrivateBalance(
        tokenContract.address,
        deployerWallet.getAddress(),
      )

      // Mint using raw amount
      const privateResult = await tokenService.mintTokensPrivate(
        tokenContract.address,
        rawAmount.toString(),
        deployerWallet.getAddress(),
        deployerWallet,
        options,
        true, // use raw amount
      )

      await privateResult.txPromise

      // Check that the raw amount was minted
      const finalPrivateBalance = await tokenService.getPrivateBalance(
        tokenContract.address,
        deployerWallet.getAddress(),
      )

      expect(finalPrivateBalance - initialPrivateBalance).toBe(rawAmount)
    })
  })

  describe("ObsidionAccountWalletWithKey tests", () => {
    let obsidionAccount: ObsidionAccountWalletWithKey
    let obsidionAccountTokenService: TokenService
    let usdcContract: TokenContract
    let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
    let obsidionPaymentMethod: SponsoredFeePaymentMethod
    let obsidionAccountService: ObsidionAccountService
    const tokenDecimalsnew = 6

    beforeAll(async () => {
      // Get the payment method for obsidion tests
      obsidionPaymentMethod = await getSponsoredFeePaymentMethod(pxe)

      const preartifact = await import(
        "../../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)

      // Deploy the authenticator contract first
      ecdsaAuthenticatorContract = (
        await EcdsaK256ModuleContract.deploy(deployerWallet, artifact)
          .send({ fee: { paymentMethod: obsidionPaymentMethod } })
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

      // Create the obsidion account wallet
      obsidionAccountService = new ObsidionAccountService(pxe, node)
      obsidionAccount = await obsidionAccountService.createObsidionAccountWallet(
        secretKey,
        ecdsaAuthWitnessProvider,
      )

      const gasSettings = GasSettings.default({
        maxFeesPerGas: await pxe.getCurrentBaseFees(),
      })
      options = {
        fee: {
          gasSettings,
          paymentMethod: obsidionPaymentMethod,
        },
      }

      console.log("Obsidion Account: ", obsidionAccount.getAddress().toString())

      // Create a token transaction service using the obsidion account
      obsidionAccountTokenService = await TokenService.create(pxe, node, obsidionAccount)

      // Deploy a token contract using the obsidion account for testing
      usdcContract = (await tokenService.deployToken(
        "USDC Coin",
        "USDC",
        tokenDecimalsnew,
        deployerWallet,
        obsidionAccount.getAddress(),
        options,
      )) as TokenContract

      contractService.setContractAddress("USDC", usdcContract.address)

      token = {
        address: usdcContract.address.toString(),
        name: "USDC Coin",
        symbol: "USDC",
        decimals: tokenDecimalsnew,
      }

      console.log("Token Contract: ", usdcContract.address.toString())

      // Mint some tokens to the obsidion account
      await usdcContract
        .withWallet(obsidionAccount)
        .methods.mint_to_public(
          obsidionAccount.getAddress(),
          parseUnits(mintAmount, tokenDecimalsnew),
        )
        .send({ fee: { paymentMethod: obsidionPaymentMethod } })
        .wait()
    })

    it("should fetch token information with ObsidionAccountWalletWithKey", async () => {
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

    it("should get balance with ObsidionAccountWalletWithKey", async () => {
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

    it("should send tokens with ObsidionAccountWalletWithKey", async () => {
      // Test sending tokens from the obsidion account
      const sendAmount = "10"
      const recipientAddress = recipientWallet.getAddress()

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
        "public",
        "public",
        undefined,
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

    it("should mint tokens with ObsidionAccountWalletWithKey", async () => {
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

    it("should mint tokens to private balance with ObsidionAccountWalletWithKey", async () => {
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

    it("should send tokens privately with ObsidionAccountWalletWithKey", async () => {
      // Test sending tokens privately from the obsidion account
      const sendAmount = "15"
      const recipientAddress = recipientWallet.getAddress()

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
        "private",
        "private",
        undefined,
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

    it("should transfer between private and public balances with ObsidionAccountWalletWithKey", async () => {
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
        "private",
        "public",
        undefined,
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
        "public",
        "private",
        undefined,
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

    it("should get both public and private balances with ObsidionAccountWalletWithKey", async () => {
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
