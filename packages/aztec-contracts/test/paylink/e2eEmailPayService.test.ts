import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  PAYLINK_SERVICE_URL,
  TEST_TOKEN,
  TEST_TOKEN_TYPE,
  MINT_AMOUNT,
  restoreFetch,
  createJwtPayload,
  setupJwtMocking,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  APPLE_AUD,
} from "../utils"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService, Visibility } from "../../src"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkParams, PaylinkService } from "../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { PaylinkStorageClient } from "../../src/services/PaylinkStorageClient"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { generateAppleSignInFixture } from "../utils/appleJwtGenerator"
import { computeNonce } from "../../src/email"

describe("e2e Email Paylink Service", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let paylinkStorageClient: PaylinkStorageClient
  let paymentLink: string
  let decryptedParams: PaylinkParams
  let emailRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let jwt: string
  let commitment: FieldLike
  let generatedAppleFixture: ReturnType<typeof generateAppleSignInFixture>
  let googleNoncePreimage: bigint
  let appleNoncePreimage: bigint

  const recipientEmail = "johnny@obsidion.xyz"

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
    recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node

    // Generate nonce preimages and compute nonces bound to recipientAccount's address
    googleNoncePreimage = Fr.random().toBigInt()
    appleNoncePreimage = Fr.random().toBigInt()
    const googleNonce = computeNonce(googleNoncePreimage, recipientAccount.getAddress().toBigInt())
    const appleNonce = computeNonce(appleNoncePreimage, recipientAccount.getAddress().toBigInt())

    // Create JWT payloads with nonces bound to recipientAccount
    const jwtPayload = createJwtPayload(recipientEmail, googleNonce)
    generatedAppleFixture = generateAppleSignInFixture("test@apple.com", appleNonce)

    const { jwt: _jwt } = setupJwtMocking(jwtPayload, undefined, generatedAppleFixture.jwks)
    jwt = _jwt

    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken(
      TEST_TOKEN.name,
      TEST_TOKEN.symbol,
      TEST_TOKEN.decimals,
      {
        minter: senderAccount.getAddress(),
        deployerAccount: senderAccount,
      },
    )
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract(TEST_TOKEN_TYPE)
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    TEST_TOKEN.address = token.toString()

    paylinkStorageClient = new PaylinkStorageClient(PAYLINK_SERVICE_URL)

    // Deploy the email registry
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )

    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    await emailRegistryService.addAudToContract()

    // Ensure senderAccount is registered with the wallet
    await wallet.setAccounts([senderAccount])

    // Create the sender's paylink service (with email registry address)
    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      paylinkStorageClient,
    )

    // Set up the receiver PXE and paylink service
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    // Ensure recipientAccount is registered with receiverWallet
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
    )

    // Mint tokens for the sender
    const mint = await tokenService.mintToken(
      tokenContract.address,
      senderAccount.getAddress(),
      MINT_AMOUNT.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )

    await mint.txPromise
  })

  afterAll(() => {
    restoreFetch()
  })

  it("computes the email commitment hash", async () => {
    const input = { email: recipientEmail }
    commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, input)
    expect(commitment).toBeDefined()
  })

  it("creates the paylink contract", async () => {
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000)),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.sendToEmail,
    )

    paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
    expect(paymentLink).toBeDefined()
  })

  it("parses the paylink url", async () => {
    decryptedParams = await PaylinkService.parsePaylinkUrl(paymentLink)
    expect(decryptedParams).toBeDefined()
  })

  it("checks if the paylink is claimed", async () => {
    const paylinkType = DEFAULT_CONTRACTS.sendToEmail
    const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
      paylinkType,
      decryptedParams.initHash,
      decryptedParams.secret,
      new TxHash(Fr.fromString(decryptedParams.txHash)),
    )
    console.log("isClaimed: ", isClaimed)
    expect(isClaimed).toBe(false)
  })

  it("claims the paylink", async () => {
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.sendToEmail,
      decryptedParams,
      {
        provider: "google",
        jwt: jwt,
        nonce_preimage: googleNoncePreimage,
      },
      token,
    )

    await claimResult.txHash
    await claimResult.txPromise

    console.log("claimResult: ", claimResult)
    expect(claimResult).toBeDefined()
  })

  it("creates the paylink contract with Apple JWT", async () => {
    const appleCommitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.sendToEmail,
      { email: "test@apple.com" },
    )
    expect(appleCommitment).toBeDefined()
    const applePaylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: appleCommitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000)),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      DEFAULT_CONTRACTS.sendToEmail,
    )
    expect(applePaylinkParams).toBeDefined()
    const applePaymentLink = await paylinkService.generatePaymentLink(applePaylinkParams)
    expect(applePaymentLink).toBeDefined()

    // parse the apple paylink url
    const appleDecryptedParams = await PaylinkService.parsePaylinkUrl(applePaymentLink)
    expect(appleDecryptedParams).toBeDefined()

    // receiver balance
    const receiverBalance = await receiverTokenService.getPrivateBalance(
      token,
      recipientAccount.getAddress(),
    )

    // claim the apple paylink
    const appleClaimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.sendToEmail,
      appleDecryptedParams,
      {
        provider: "apple",
        jwt: generatedAppleFixture.fixture.identityToken,
        authorizationCode: generatedAppleFixture.fixture.authorizationCode,
        nonce_preimage: appleNoncePreimage,
      },
      token,
    )
    expect(appleClaimResult).toBeDefined()
    await appleClaimResult.txHash
    await appleClaimResult.txPromise
    console.log("appleClaimResult: ", appleClaimResult)
    expect(appleClaimResult).toBeDefined()

    // balance after the claim
    const balanceAfter = await receiverTokenService.getPrivateBalance(
      token,
      recipientAccount.getAddress(),
    )

    expect(balanceAfter).toBeGreaterThan(receiverBalance)
  })

  it("can refund during the grace period", async () => {
    // this will all happen with the sender account
    const appleCommitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.sendToEmail,
      { email: "test@apple.com" },
    )
    expect(appleCommitment).toBeDefined()
    const applePaylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: appleCommitment,
        token: token,
        registry_address: emailRegistryAddress,
        from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
      },
      DEFAULT_CONTRACTS.sendToEmail,
    )
    expect(applePaylinkParams).toBeDefined()

    // balance before the refund
    const balanceBefore = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("balanceBefore: ", balanceBefore)
    expect(balanceBefore).toBeDefined()

    // can do that the user cannot claim in this period
    const claimResult = await receiverPaylinkService.claimPaylink(
      DEFAULT_CONTRACTS.sendToEmail,
      applePaylinkParams,
      {
        provider: "apple",
        jwt: generatedAppleFixture.fixture.identityToken,
        authorizationCode: generatedAppleFixture.fixture.authorizationCode, // still need to finger out what to do with this
        nonce_preimage: appleNoncePreimage,
      },
      token,
    )

    await expect(claimResult.txPromise).rejects.toThrow() // should throw because the claim window is not open

    // they have to consume the note they created?
    // refund the paylink
    const refundResult = await paylinkService.refundPaylink(
      DEFAULT_CONTRACTS.sendToEmail,
      applePaylinkParams.secret,
      applePaylinkParams.initHash,
      token,
      applePaylinkParams.ciphertext,
      new TxHash(Fr.fromString(applePaylinkParams.txHash)),
      true,
      {
        profile: true,
      },
    )
    expect(refundResult).toBeDefined()
    await refundResult.txHash
    await refundResult.txPromise
    console.log("refundResult: ", refundResult)
    expect(refundResult).toBeDefined()

    // balance after the refund
    const balanceAfter = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("balanceAfter: ", balanceAfter)
    expect(balanceAfter).toBeGreaterThan(balanceBefore)
  })
})
