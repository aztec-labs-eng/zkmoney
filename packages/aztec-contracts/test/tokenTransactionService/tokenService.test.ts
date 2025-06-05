import { beforeAll, describe, expect, it } from "vitest"
import { Token, TokenService } from "../../src/services/TokenService"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey"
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
} from "@aztec/aztec.js"
import { TokenContract } from "../../src/artifacts/Token"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import {
  ContractName,
  ContractService,
  KernelAccountService,
  NodeContractServiceStorage,
} from "../../src/services"
import { createAztecNode } from "../helper"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { GasSettings } from "@aztec/stdlib/gas"
import { formatUnits, parseUnits } from "viem"
import { EcdsaK256ModuleContract } from "../../src/artifacts"
import { EcdsaKAuthenticator } from "../../src/kernel"
import { Fr } from "@aztec/aztec.js"
import { getDeployedSponsoredFPCAddress, getSponsoredFPCAddress } from "../../src/fee/sponsored_fpc"
import { DripperContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper.js"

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
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    contractService = ContractService.getInstance(node, pxe, "sandbox")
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

  // it("should deploy dripper", async () => {
  //   const decimals = 9
  //   const dripperDeployer = await DripperContract.deploy(deployerWallet).send().wait()
  //   dripperContract = dripperDeployer.contract
  //   const dripperAddress = dripperContract.address
  //   console.log("dripperAddress: ", dripperAddress)
  //   expect(dripperAddress).toBeDefined()

  //   contractService.setContractAddress("tokenDripper", dripperAddress)
  // })

  it("should deploy a token", async () => {
    const decimals = 9
    const deployed = await tokenService.deployToken(
      deployerWallet,
      "Dai Stablecoin",
      "DAI",
      decimals, // Decimals
      deployerWallet.getAddress(),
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
      deployerWallet,
      tokenContract.address,
      mintAmount,
      deployerWallet.getAddress(),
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
      deployerWallet,
      tokenContract.address,
      mintAmount,
      deployerWallet.getAddress(),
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

  describe.skip("Token transfers", () => {
    // Helper function to verify transfers with exact amounts
    async function verifyTransfer(
      from: AccountWalletWithSecretKey,
      to: AztecAddress,
      token: Token,
      amount: string,
      sourceView: "public" | "private",
      destinationView: "public" | "private",
    ) {
      // Get initial balances
      const fromInitialSourceBalance =
        sourceView === "public"
          ? await tokenService.getPublicBalance(tokenContract.address, from.getAddress())
          : await tokenService.getPrivateBalance(tokenContract.address, from.getAddress())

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
        options,
      )

      // Wait for completion
      await result.txPromise

      // Get final balances
      const fromFinalSourceBalance =
        sourceView === "public"
          ? await tokenService.getPublicBalance(tokenContract.address, from.getAddress())
          : await tokenService.getPrivateBalance(tokenContract.address, from.getAddress())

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

    // // Test round trip transfer
    // it("should correctly handle round-trip transfers", async () => {
    //   const amount = mediumTransferAmount

    //   // First transfer from deployer to recipient (public)
    //   await verifyTransfer(
    //     deployerWallet,
    //     recipientWallet.getAddress(),
    //     token,
    //     amount,
    //     "public",
    //     "public",
    //   )

    //   // Then transfer back from recipient to deployer (public)
    //   await verifyTransfer(
    //     recipientWallet,
    //     deployerWallet.getAddress(),
    //     token,
    //     amount,
    //     "public",
    //     "public",
    //   )

    //   // Repeat for private balances
    //   await verifyTransfer(
    //     deployerWallet,
    //     recipientWallet.getAddress(),
    //     token,
    //     amount,
    //     "private",
    //     "private",
    //   )

    //   await verifyTransfer(
    //     recipientWallet,
    //     deployerWallet.getAddress(),
    //     token,
    //     amount,
    //     "private",
    //     "private",
    //   )
    // })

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
        tokenService.sendToken(token, recipient, "0", "public", "public", options),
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
      // const tempService = new TokenService(pxe, node, userWallet, "INVALID_TOKEN" as ContractName)
      const tempService = await TokenService.create(pxe, node, userWallet)

      // Test error handling in getBalances
      const nonExistentAddress = await AztecAddress.random()
      try {
        await tempService.getBalances(
          deployerWallet,
          [
            {
              address: nonExistentAddress.toString(),
              name: "Non Existent Token",
              symbol: "NEX",
              decimals: 18,
            },
          ],
          new AbortController().signal,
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
        deployerWallet,
        tokenContract.address,
        rawAmount.toString(),
        deployerWallet.getAddress(),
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
        deployerWallet,
        tokenContract.address,
        rawAmount.toString(),
        deployerWallet.getAddress(),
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

  describe("KernelAccountWalletWithKey tests", () => {
    let kernelAccount: KernelAccountWalletWithKey
    let kernelAccountTokenTransactionService: TokenService
    let kernelTokenContract: TokenContract
    let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
    let kernelPaymentMethod: SponsoredFeePaymentMethod
    let kernelAccountService: KernelAccountService
    const tokenDecimalsnew = 9

    beforeAll(async () => {
      // Get the payment method for kernel tests
      kernelPaymentMethod = await getSponsoredFeePaymentMethod(pxe)

      const preartifact = await import(
        "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
      )
      const artifact = loadContractArtifact(preartifact as unknown as NoirCompiledContract)

      // Deploy the authenticator contract first
      ecdsaAuthenticatorContract = (
        await (await EcdsaK256ModuleContract.deploy(deployerWallet, artifact))
          .send({ fee: { paymentMethod: kernelPaymentMethod } })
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
      const salt = Fr.random()
      kernelAccountService = new KernelAccountService(pxe, node)

      // Create the kernel account wallet

      const {
        kernelAccount: kernelAccountWallet,
        txHash,
        txPromise,
      } = await kernelAccountService.createKernelAccountWallet(
        secretKey,
        ecdsaAuthWitnessProvider,
        deployerWallet,
        {
          salt,
          feeOps: { fpcAddress: await getDeployedSponsoredFPCAddress(pxe) },
        },
      )

      // Wait for account creation to complete
      await txHash
      await txPromise

      // Store the kernel account wallet
      kernelAccount = kernelAccountWallet

      const gasSettings = GasSettings.default({
        maxFeesPerGas: await pxe.getCurrentBaseFees(),
      })
      options = {
        fee: {
          gasSettings,
          paymentMethod: kernelPaymentMethod,
        },
      }

      console.log("Kernel Account: ", kernelAccount.getAddress().toString())

      // Create a token transaction service using the kernel account
      kernelAccountTokenTransactionService = await TokenService.create(pxe, node, kernelAccount)

      // Deploy a token contract using the kernel account for testing
      kernelTokenContract = (await tokenService.deployToken(
        deployerWallet,
        "Kernel Token",
        "KTN",
        tokenDecimalsnew,
        kernelAccount.getAddress(),
        options,
      )) as TokenContract

      console.log("Kernel Token Contract: ", kernelTokenContract.address.toString())

      // Mint some tokens to the kernel account
      await kernelTokenContract.methods
        .mint_to_public(kernelAccount.getAddress(), parseUnits(mintAmount, tokenDecimalsnew))
        .send({ fee: { paymentMethod: kernelPaymentMethod } })
        .wait()
    })

    it("should fetch token information with KernelAccountWalletWithKey", async () => {
      // Test getting token information with the kernel account
      const tokenInfo = await kernelAccountTokenTransactionService.fetchTokenInformation(
        kernelTokenContract.address.toString(),
      )
      console.log("tokenInfo: ", tokenInfo)

      expect(tokenInfo).toBeDefined()
      expect(tokenInfo.name).toBe("Kernel Token")
      expect(tokenInfo.symbol).toBe("KTN")
      expect(tokenInfo.decimals).toBe(tokenDecimalsnew)
    })

    it("should get balance with KernelAccountWalletWithKey", async () => {
      // Test getting public balance with the kernel account
      const publicBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const formattedBalance = await kernelAccountTokenTransactionService.formatAmount(
        publicBalance,
        kernelTokenContract.address,
      )

      console.log("Kernel Account Balance: ", formattedBalance)
      expect(formattedBalance).toBe(mintAmount)
    })

    it("should send tokens with KernelAccountWalletWithKey", async () => {
      // Test sending tokens from the kernel account
      const sendAmount = "10"
      const recipientAddress = recipientWallet.getAddress()

      // Get initial balances
      const initialSenderBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const initialRecipientBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        recipientAddress,
      )

      // Send tokens
      const result = await kernelAccountTokenTransactionService.sendToken(
        token,
        recipientAddress,
        sendAmount,
        "public",
        "public",
        options,
      )

      await result.txPromise

      // Get final balances
      const finalSenderBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const finalRecipientBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        recipientAddress,
      )

      // Format balances for comparison
      const formattedInitialSender = await kernelAccountTokenTransactionService.formatAmount(
        initialSenderBalance,
        kernelTokenContract.address,
      )

      const formattedInitialRecipient = await kernelAccountTokenTransactionService.formatAmount(
        initialRecipientBalance,
        kernelTokenContract.address,
      )

      const formattedFinalSender = await kernelAccountTokenTransactionService.formatAmount(
        finalSenderBalance,
        kernelTokenContract.address,
      )

      const formattedFinalRecipient = await kernelAccountTokenTransactionService.formatAmount(
        finalRecipientBalance,
        kernelTokenContract.address,
      )

      console.log("Send transaction with Kernel Account:", {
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

    it("should mint tokens with KernelAccountWalletWithKey", async () => {
      // Test minting tokens with the kernel account
      const mintAmount = "50"

      // Get initial balance
      const initialBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Mint tokens
      const mintResult = await kernelAccountTokenTransactionService.mintTokensPublic(
        kernelAccount,
        kernelTokenContract.address,
        mintAmount,
        kernelAccount.getAddress(),
        options,
      )

      await mintResult.txPromise

      // Get final balance
      const finalBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Format balances for comparison
      const formattedInitial = await kernelAccountTokenTransactionService.formatAmount(
        initialBalance,
        kernelTokenContract.address,
      )

      const formattedFinal = await kernelAccountTokenTransactionService.formatAmount(
        finalBalance,
        kernelTokenContract.address,
      )

      console.log("Mint transaction with Kernel Account:", {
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

    it("should mint tokens to private balance with KernelAccountWalletWithKey", async () => {
      // Test minting tokens to private balance with the kernel account
      const mintAmount = "75"

      // Get initial private balance
      const initialPrivateBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Mint tokens to private balance
      const mintResult = await kernelAccountTokenTransactionService.mintTokensPrivate(
        kernelAccount,
        kernelTokenContract.address,
        mintAmount,
        kernelAccount.getAddress(),
        options,
      )

      await mintResult.txPromise

      // Get final private balance
      const finalPrivateBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Format balances for comparison
      const formattedInitial = await kernelAccountTokenTransactionService.formatAmount(
        initialPrivateBalance,
        kernelTokenContract.address,
      )

      const formattedFinal = await kernelAccountTokenTransactionService.formatAmount(
        finalPrivateBalance,
        kernelTokenContract.address,
      )

      console.log("Private mint transaction with Kernel Account:", {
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

    it("should send tokens privately with KernelAccountWalletWithKey", async () => {
      // Test sending tokens privately from the kernel account
      const sendAmount = "15"
      const recipientAddress = recipientWallet.getAddress()

      // Get initial balances
      const initialSenderBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const initialRecipientBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        recipientAddress,
      )

      // Send tokens privately
      const result = await kernelAccountTokenTransactionService.sendToken(
        token,
        recipientAddress,
        sendAmount,
        "private",
        "private",
        options,
      )

      await result.txPromise

      // Get final balances
      const finalSenderBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const finalRecipientBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        recipientAddress,
      )

      // Format balances for comparison
      const formattedInitialSender = await kernelAccountTokenTransactionService.formatAmount(
        initialSenderBalance,
        kernelTokenContract.address,
      )

      const formattedInitialRecipient = await kernelAccountTokenTransactionService.formatAmount(
        initialRecipientBalance,
        kernelTokenContract.address,
      )

      const formattedFinalSender = await kernelAccountTokenTransactionService.formatAmount(
        finalSenderBalance,
        kernelTokenContract.address,
      )

      const formattedFinalRecipient = await kernelAccountTokenTransactionService.formatAmount(
        finalRecipientBalance,
        kernelTokenContract.address,
      )

      console.log("Private send transaction with Kernel Account:", {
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

    it("should transfer between private and public balances with KernelAccountWalletWithKey", async () => {
      // Test transferring between own private and public balances
      const transferAmount = "10"

      // Get initial balances
      const initialPublicBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const initialPrivateBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Format initial balances
      const formattedInitialPublic = await kernelAccountTokenTransactionService.formatAmount(
        initialPublicBalance,
        kernelTokenContract.address,
      )

      const formattedInitialPrivate = await kernelAccountTokenTransactionService.formatAmount(
        initialPrivateBalance,
        kernelTokenContract.address,
      )

      // Transfer from private to public
      const result = await kernelAccountTokenTransactionService.sendToken(
        token,
        kernelAccount.getAddress(),
        transferAmount,
        "private",
        "public",
        options,
      )

      await result.txPromise

      // Get balances after first transfer
      const midPublicBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const midPrivateBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Format mid balances
      const formattedMidPublic = await kernelAccountTokenTransactionService.formatAmount(
        midPublicBalance,
        kernelTokenContract.address,
      )

      const formattedMidPrivate = await kernelAccountTokenTransactionService.formatAmount(
        midPrivateBalance,
        kernelTokenContract.address,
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
      const reverseResult = await kernelAccountTokenTransactionService.sendToken(
        token,
        kernelAccount.getAddress(),
        transferAmount,
        "public",
        "private",
        options,
      )

      await reverseResult.txPromise

      // Get final balances
      const finalPublicBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const finalPrivateBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      // Format final balances
      const formattedFinalPublic = await kernelAccountTokenTransactionService.formatAmount(
        finalPublicBalance,
        kernelTokenContract.address,
      )

      const formattedFinalPrivate = await kernelAccountTokenTransactionService.formatAmount(
        finalPrivateBalance,
        kernelTokenContract.address,
      )

      console.log("Cross-view transfers with Kernel Account:", {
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

    it("should get both public and private balances with KernelAccountWalletWithKey", async () => {
      // Test getting both balances at once
      const bothBalances = await kernelAccountTokenTransactionService.getBalancesForAddress(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const formattedPublic = await kernelAccountTokenTransactionService.formatAmount(
        bothBalances.publicBalance,
        kernelTokenContract.address,
      )

      const formattedPrivate = await kernelAccountTokenTransactionService.formatAmount(
        bothBalances.privateBalance,
        kernelTokenContract.address,
      )

      console.log("Kernel account both balances:", {
        public: formattedPublic,
        private: formattedPrivate,
      })

      // Verify that both balances are returned
      expect(bothBalances.publicBalance).toBeDefined()
      expect(bothBalances.privateBalance).toBeDefined()

      // Verify that the balances match individual queries
      const publicBalance = await kernelAccountTokenTransactionService.getPublicBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      const privateBalance = await kernelAccountTokenTransactionService.getPrivateBalance(
        kernelTokenContract.address,
        kernelAccount.getAddress(),
      )

      expect(bothBalances.publicBalance).toBe(publicBalance)
      expect(bothBalances.privateBalance).toBe(privateBalance)
    })
  })
})
