import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { setupAdditionalPXE, setupTest } from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import {
  bytesToFields,
  ContractService,
  EMAIL_LEN,
  ObsidionWalletTest,
  stringToFixedByteArray,
  TokenService,
  Visibility,
} from "../../src"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { attestation2 } from "../payToEmail/twitterTLSFixture"
import { PayLinkAsset } from "../../src/services/PTENoDeploy"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkParams, PaylinkService, PaylinkType } from "../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { PaylinkStorageClient } from "../../src/services/PaylinkStorageClient"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { AttestationFile } from "../../src/twitter/att_verifier_parsing/src"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"

const DEFAULT_ACCOUNT_INDEX = 0
const SENDER_ACCOUNT_INDEX = 1
const RECEIVER_ACCOUNT_INDEX = 2

const asset: PayLinkAsset = {
  name: "USDC",
  symbol: "USDC",
  address: "",
  decimals: 9,
}

describe("e2e Twitter ZK TLS", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: AccountWithSecretKey
  let senderAccount: AccountWithSecretKey
  let recipientAccount: AccountWithSecretKey
  let contractService: ContractService
  let paymentMethod: SponsoredFeePaymentMethod
  let token: AztecAddress
  let tokenService: TokenService
  let mint_amount: number
  let node: AztecNode
  let paylinkService: PaylinkService
  let paylinkStorageClient: PaylinkStorageClient
  let paymentLink: string
  let decryptedParams: PaylinkParams
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _paymentMethod,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
    recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = _contractService
    paymentMethod = _paymentMethod
    node = _wallet.node

    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract("USDC")
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    // console.log("token deployed paytoemail", token.toString())

    asset.address = token.toString()

    // Mint enough tokens for the test
    // We're using raw amount directly with useRawAmount=true
    mint_amount = Number(1000000000000000000)

    const backendUrl = "http://localhost:5020"
    paylinkStorageClient = new PaylinkStorageClient(backendUrl)

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      undefined,
      paylinkStorageClient,
    )

    const mint = await tokenService.mintToken(
      tokenContract.address,
      senderAccount.getAddress(),
      mint_amount.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )

    await mint.txPromise
  })

  it("deal with the input param", async () => {
    // TODO: depending on the paylink type, we will need to deal with
    // the input param differently for the paylink type
    const input = { username: "niallinio" }
    const commitment = await paylinkService.computeCommitmentHash("twitter", input)
    expect(commitment).toBeDefined()
  })

  it("deals with email address commitment", async () => {
    const input = { email: "johnsilver@gmail.com" }
    const commitment = await paylinkService.computeCommitmentHash("email", input)
    expect(commitment).toBeDefined()

    // reconstruct the commitment by hand
    const emailBytes = stringToFixedByteArray(input.email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = poseidon2Hash(emailFields)
    expect(emailHash).toBe(commitment)
  })

  it("deals with name commitment", async () => {
    const input = { firstName: "John", lastName: "Silver" }
    const commitment = await paylinkService.computeCommitmentHash("zkp_name", input)
    expect(commitment).toBeDefined()
  })

  it("creates the paylink contract", async () => {
    const input = { username: "niallinio" }
    const commitment = await paylinkService.computeCommitmentHash("twitter", input)
    const paylinkParams = await paylinkService.createPaylinkContract(
      {
        amount: 1000000n,
        hash: commitment,
        token: token,
        from_claimable: BigInt(Math.floor(Date.now() / 1000)),
        until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      },
      "twitter",
    )

    // generate the payment link
    paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
    // console.log("paymentLink: ", paymentLink)
    expect(paymentLink).toBeDefined()
  })

  /////////////////// NEW PXE /////////////////////

  it("parses the paylink url", async () => {
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet

    // make new tokenService
    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)

    // register the token in the receiver pxe
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })

    // make new paylinkService
    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService, // is the same contract service ok?
    )

    decryptedParams = await PaylinkService.parsePaylinkUrl(paymentLink)
    // console.log("decryptedParams: ", decryptedParams)
    expect(decryptedParams).toBeDefined()
  })

  it.skip("detects tampering of the paylink url", async () => {
    //TODO: get the paylink and intercept the data somehow, the hash wont match
  })

  it("checks if the paylink is claimed", async () => {
    // reconstruct the contract address
    const paylinkType = "twitter" as PaylinkType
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
    // Ideal Devex is that i just pass this in and it works.
    const attestationDataa: AttestationFile = JSON.parse(JSON.stringify(attestation2))

    const claimResult = await receiverPaylinkService.claimPaylink(
      "twitter",
      decryptedParams,
      attestationDataa,
      token,
    )

    await claimResult.txHash
    await claimResult.txPromise

    console.log("claimResult: ", claimResult)

    expect(claimResult).toBeDefined()
  })
})
