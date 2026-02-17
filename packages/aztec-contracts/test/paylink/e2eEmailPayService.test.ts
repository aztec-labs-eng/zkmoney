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
} from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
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
import { ContractArtifact } from "@aztec/aztec.js/abi"

describe("e2e Email Paylink Service", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: AccountWithSecretKey
  let senderAccount: AccountWithSecretKey
  let recipientAccount: AccountWithSecretKey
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

  const recipientEmail = "johnny@obsidion.xyz"

  beforeAll(async () => {
    // Setup JWT mocking before wallet/account setup
    const jwtPayload = createJwtPayload(recipientEmail)
    const { jwt: _jwt } = setupJwtMocking(jwtPayload)
    jwt = _jwt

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
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    await emailRegistryService.addAudToContract()

    // Create the sender's paylink service (with email registry address)
    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      paylinkStorageClient,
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
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.sendToEmail,
      input,
    )
    expect(commitment).toBeDefined()
  })

  it("creates the paylink contract", async () => {
    const input = { email: recipientEmail }
    const commitment = await paylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.sendToEmail,
      input,
    )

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
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet

    // Create a new token service for the receiver
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)

    // Register the token in the receiver's PXE
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })

    // Create the receiver's paylink service (with email registry address)
    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
    )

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
      jwt,
      token,
    )

    await claimResult.txHash
    await claimResult.txPromise

    console.log("claimResult: ", claimResult)
    expect(claimResult).toBeDefined()
  })
})
