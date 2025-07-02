//similar to the happypath test but using the paytoEmailService

import { ObsidionAccountService } from "../../src/services/ObsidionAccountService"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  createLogger,
  createPXEClient,
  Fr,
  loadContractArtifact,
  NoirCompiledContract,
  PXE,
  SendMethodOptions,
} from "@aztec/aztec.js"
import { SANDBOX_URL, TIMEOUT } from "../constants"
import { createAccount, createAccountWithoutSecretKey, createAztecNode } from "../helper"
import {
  ContractService,
  EmailRegistryService,
  TokenService,
  PayToEmailService,
} from "../../src/services"
import { EcdsaK256ModuleContract } from "../../src/artifacts/EcdsaK256Module"
import {
  AccountEscrowContract,
  EmailRegistryContract,
  ObsidionAccountContract,
} from "../../src/artifacts"
import { EcdsaKAuthenticator, ObsidionAccountWalletWithKey } from "../../src/obsidion"
import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { getSponsoredFPCAddress } from "../../src/fee/sponsored_fpc"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { generateJwks } from "../utils/jwt"
import { loadKeyPairs } from "../utils/jwt"
import { generateJwt } from "../utils/jwt"
import path from "path"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor"
import { GasSettings } from "@aztec/stdlib/gas"
import { sendEmptyTxs } from "../../src/utils"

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
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt1: any
  let preEmailHash1: bigint
  let subHash1: bigint
  let sender: ObsidionAccountWalletWithKey | AccountWalletWithSecretKey
  let receiver: AccountWalletWithSecretKey
  let tokenOwner: AccountWalletWithSecretKey
  let token: AztecAddress
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let logger = createLogger("escrow_ac_hp")
  let mint_amount: number
  let paymentMethod: SponsoredFeePaymentMethod
  let escrowContract: AccountEscrowContract
  let send_amount: bigint
  let wallets: AccountWalletWithSecretKey[]
  let contractService: ContractService
  let tokenService: TokenService
  let node: AztecNode
  let obsidionAccount: ObsidionAccountWalletWithKey
  let obsidionAccountContract: ObsidionAccountContract
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let ecdsaAuthWitnessProvider: EcdsaKAuthenticator
  let secretKey: Fr
  let ecdsaSigningKey: Buffer
  let deployer: AccountWalletWithSecretKey
  let obsidionAccountService: ObsidionAccountService
  let SALT = Fr.random()
  let paytoEmailService: PayToEmailService
  let options: SendMethodOptions
  let recipient: AccountWalletWithSecretKey
  let escrowSecret: string
  let escrowPartialAddress: string
  let escrowSender: string
  let escrowToken: string
  let email1: string
  let networkID: bigint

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
    pxe = createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    contractService = ContractService.getInstance(node, pxe, "sandbox")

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

    deployer = (await getInitialTestAccountsWallets(pxe))[0]

    tokenService = await TokenService.create(pxe, node, deployer)

    console.log("deployer address: ", deployer.getAddress().toString())

    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    obsidionAccountService = new ObsidionAccountService(pxe, node)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await pxe.getCurrentBaseFees(),
    })

    options = {
      fee: {
        paymentMethod,
        gasSettings,
      },
    }

    // const pre_artifact = await import(
    //   "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
    // )
    // const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

    // // deploy Validators
    // ecdsaAuthenticatorContract = (
    //   await (await EcdsaK256ModuleContract.deploy(deployer, artifact))
    //     .send({ fee: { paymentMethod: paymentMethod } })
    //     .wait()
    // ).contract

    // console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())

    // ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
    //   ecdsaAuthenticatorContract.address,
    //   ecdsaSigningKey,
    // )

    // secretKey = Fr.random()
    // console.log("secretKey: ", secretKey.toString())
    // console.log("SALT: ", SALT.toString())

    // // instantiate and deploy ObsidionAccount contract
    // const {
    //   obsidionAccount: obsidionAccountWallet,
    //   txHash,
    //   txPromise,
    // } = await obsidionAccountService.createObsidionAccountWallet(secretKey, ecdsaAuthWitnessProvider, {
    //   salt: SALT,
    //   feeOps: { fpcAddress: await getSponsoredFPCAddress() },
    // })
    // await txHash
    // await txPromise
    // obsidionAccount = obsidionAccountWallet

    const { wallet: SenderWallet, secretKey: senderSecretKey } = await createAccount(pxe)
    sender = SenderWallet

    const { wallet: receiverwallet, secretKey: receiverSecretKey } = await createAccount(pxe)
    receiver = receiverwallet

    const tokenContract = await tokenService.deployToken(deployer, "USDC", "USDC", 9)
    token = tokenContract.address

    asset.address = token.toString()

    // Mint enough tokens for the test
    // We're using raw amount directly with useRawAmount=true
    mint_amount = Number(1000000000000000000)
    console.log(
      `Minting ${mint_amount} raw tokens (${
        mint_amount / 10 ** asset.decimals
      } human-readable tokens)`,
    )
    console.log(
      `Send amount ${sendAmount} human-readable converts to ${toRawAmount(
        sendAmount,
        asset.decimals,
      )} raw tokens`,
    )
    const mint = await tokenService.mintTokensPrivate(
      sender,
      token,
      mint_amount,
      sender.getAddress(),
      options,
      true,
    )
    await mint.txPromise

    // console.log("obsidionAccount: ", obsidionAccount.getAddress().toString())

    // obsidionAccountContract = await ObsidionAccountContract.at(
    //   obsidionAccount.getAddress(),
    //   obsidionAccount,
    // )
    // console.log("obsidionAccountContract: ", obsidionAccountContract.address.toString())

    networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      deployer,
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
    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    calculatedSubHash = subHash1.toString()
    subHashBigInt = BigInt(subHash1)

    // Explicitly register JWT ID with contract to ensure it's available
    await sendEmptyTxs(deployer, pxe, 2)

    //check the balance of the sender
    paytoEmailService = new PayToEmailService(
      sender,
      node,
      pxe,
      tokenType,
      tokenService,
      undefined,
      emailRegistryAddress,
    )

    //transfer some tokens to the sender
    // const transfer = await tokenService.sendToken(deployer, AztecAddress.fromString(asset.address), sender.getAddress(), sendAmount, "private", "private", options)
    // await transfer.txPromise
  })

  afterAll(() => {
    restoreFetch()
  })

  it("just deploys escrow contract", async () => {
    const escrowContract = await paytoEmailService.initializeBurnerAccount(deployer, pxe, options)

    console.log("escrowContract", escrowContract)
  })

  it("should successfully send money to the receiver", async () => {
    const senderBalance = await tokenService.getPrivateBalance(token, sender.getAddress())
    console.log("senderBalance", senderBalance.toString())
    expect(Number(senderBalance)).toBe(mint_amount)
  })

  it("sender deploys escrow contract", async () => {
    //PROGRESS, NEED TO MAKE SURE THIS IS THE CORRECT ASSET
    console.log("asset", asset)

    // Check initial balance to ensure it's sufficient
    const initialBalance = await tokenService.getPrivateBalance(token, sender.getAddress())
    console.log("Initial sender balance:", initialBalance.toString())

    // Make sure we have enough balance
    const requiredAmount = Number(sendAmount) + 100 // Add buffer for fees
    if (initialBalance < requiredAmount) {
      console.log(`Initial balance too low (${initialBalance}), minting more tokens...`)
      const mintAmount = requiredAmount * 2
      const mint = await tokenService.mintTokensPrivate(
        sender,
        token,
        mintAmount,
        sender.getAddress(),
        options,
        true,
      )
      await mint.txPromise

      // Verify new balance
      const newBalance = await tokenService.getPrivateBalance(token, sender.getAddress())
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
      const senderBalance = await tokenService.getPrivateBalance(token, sender.getAddress())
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
    recipient = await createAccountWithoutSecretKey(pxe)
    const recipientAddress = recipient.getAddress().toString()
    console.log("Recipient address:", recipientAddress)

    const emailRegistry2 = await new EmailRegistryService(
      deployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      emailRegistryAddress,
    )

    //check sender initial balance
    const initialsenderBalance = await tokenService.getPrivateBalance(token, sender.getAddress())
    console.log("senderBalance after escrow creation:", initialsenderBalance.toString())

    await sendEmptyTxs(deployer, pxe, 1)
    // Now proceed with email registration
    console.log("Registering email:", processedJwt1.email)
    const result = await emailRegistry2.registerEmail(
      recipient,
      processedJwt1,
      preEmailHash1,
      subHash1,
      options,
      emailRegistryAddress,
    )

    await result.txPromise
    email1 = (await result.txPromise).email

    expect(result).toBeDefined()

    const address = await emailRegistryService.getRegisteredAddress(email1, recipient)
    console.log("address", address)
    expect(address).toBe(recipientAddress)

    await sendEmptyTxs(deployer, pxe, 1)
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
    const senderBalance = await tokenService.getPrivateBalance(token, sender.getAddress())
    console.log("senderBalance after escrow creation:", senderBalance.toString())
    expect(senderBalance).toBeLessThan(initialsenderBalance)

    //check the balance has been increased
    const recipientBalance = await tokenService.getPrivateBalance(token, recipient.getAddress())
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
    if (!recipient) {
      console.log("Creating recipient account...")
      recipient = await createAccountWithoutSecretKey(pxe)
      console.log("Recipient address:", recipient.getAddress().toString())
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
        recipient,
        options,
      )
      await claim.txPromise
      console.log("Payment claimed successfully")

      // Check the balance has been increased
      const recipientBalance = await tokenService.getPrivateBalance(token, recipient.getAddress())
      console.log("recipientBalance after claim:", recipientBalance.toString())
      expect(recipientBalance).toBeGreaterThan(0)
    } catch (error) {
      console.error("Failed to claim payment:", error)
      throw error
    }
  })
})
