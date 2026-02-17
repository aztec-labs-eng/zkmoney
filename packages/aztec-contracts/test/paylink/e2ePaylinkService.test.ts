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
import { TwitterTLSContract } from "../../src/artifacts/TwitterTLS"
import { attestation2, attestation3 } from "../payToEmail/twitterTLSFixture"
import { PayLinkAsset } from "../../src/services/PTENoDeploy"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { PaylinkParams, PaylinkService, PaylinkType } from "../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { PaylinkStorageClient } from "../../src/services/PaylinkStorageClient"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { AttestationFile, parseHashingData } from "../../src/twitter/att_verifier_parsing/src"
import { TwitterClaimInput } from "../../src/services/paylink/types"

const MAX_RESPONSE_NUM = 1
const ALLOWED_URL = ["https://api.x.com"]
const GRUMPKIN_BATCH_SIZE = 253
const MAX_URL_LEN = 1024

const DEFAULT_ACCOUNT_INDEX = 0
const SENDER_ACCOUNT_INDEX = 1
const RECEIVER_ACCOUNT_INDEX = 2

const tokenType = "USDC"
const asset: PayLinkAsset = {
  name: "USDC",
  symbol: "USDC",
  address: "",
  decimals: 9,
}

describe("Twitter ZK TLS", () => {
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

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _paymentMethod,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]
    contractService = _contractService
    paymentMethod = _paymentMethod
    node = _wallet.node

    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    token = tokenContract.address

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

  it("parses the paylink url", async () => {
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
    const isClaimed = await paylinkService.isPaylinkClaimed(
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

    const parsedAttestation = parseHashingData(attestationDataa, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URL,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    })

    // Transform to TwitterClaimInput format (singular fields from first array element)
    const twitterClaimInput: TwitterClaimInput = {
      publicKeyX: parsedAttestation.publicKeyX as any,
      publicKeyY: parsedAttestation.publicKeyY as any,
      hash: parsedAttestation.hash as any,
      signature: parsedAttestation.signature as any,
      requestUrl: parsedAttestation.requestUrls[0] as any,
      allowedUrl: parsedAttestation.allowedUrls[0] as any,
      dataHash: parsedAttestation.dataHashes[0] as any,
      plainJsonResponse: parsedAttestation.plainJsonResponses[0] as any,
      id: parsedAttestation.id as any,
    }

    const claimResult = await paylinkService.claimPaylink(
      "twitter",
      decryptedParams,
      twitterClaimInput,
      token,
    )

    await claimResult.txHash
    await claimResult.txPromise

    console.log("claimResult: ", claimResult)

    expect(claimResult).toBeDefined()
  })
})
