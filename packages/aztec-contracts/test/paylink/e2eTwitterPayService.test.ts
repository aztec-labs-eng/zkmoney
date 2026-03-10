// import { beforeAll, it, describe, expect } from "vitest"
// import {
//   DEFAULT_ACCOUNT_INDEX,
//   RECEIVER_ACCOUNT_INDEX,
//   SENDER_ACCOUNT_INDEX,
//   setupAdditionalPXE,
//   setupTest,
//   TEST_TOKEN,
// } from "../utils"
// import { shouldProfile } from "../utils/testFlags.js"
// import { Account, AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
// import {
//   ContractService,
//   DEFAULT_CONTRACTS,
//   ObsidionWalletTest,
//   TokenService,
//   Visibility,
// } from "../../src"
// import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
// import { attestation2 } from "../payToEmail/twitterTLSFixture"
// import { AztecAddress } from "@aztec/aztec.js/addresses"
// import { PaylinkParams, PaylinkService } from "../../src/services/PaylinkService"
// import { AztecNode } from "@aztec/aztec.js/node"
// import { PaylinkStorageClient } from "../../src/services/PaylinkStorageClient"
// import { TxHash } from "@aztec/stdlib/tx"
// import { Fr } from "@aztec/aztec.js/fields"
// import { AttestationFile } from "../../src/twitter/att_verifier_parsing/src"
// import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
// import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"

// const profile = shouldProfile()

// describe("e2e Twitter ZK TLS", () => {
//   let wallet: ObsidionWalletTest
//   let deployerAccount: BaseAccount
//   let senderAccount: BaseAccount
//   let recipientAccount: BaseAccount
//   let contractService: ContractService
//   let paymentMethod: SponsoredFeePaymentMethod
//   let token: AztecAddress
//   let tokenService: TokenService
//   let mint_amount: number
//   let node: AztecNode
//   let paylinkService: PaylinkService
//   let paylinkStorageClient: PaylinkStorageClient
//   let paymentLink: string
//   let decryptedParams: PaylinkParams
//   let receiverWallet: ObsidionWalletTest
//   let receiverTokenService: TokenService
//   let receiverPaylinkService: PaylinkService
//   let tokenInstance: ContractInstanceWithAddress
//   let tokenArtifact: ContractArtifact
//   let commitment: FieldLike
//   let attestationDataa: AttestationFile

//   beforeAll(async () => {
//     const {
//       wallet: _wallet,
//       accounts: _accounts,
//       contractService: _contractService,
//       sponsoredFeePaymentMethod: _paymentMethod,
//     } = await setupTest()

//     wallet = _wallet
//     deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
//     senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
//     recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
//     contractService = _contractService
//     paymentMethod = _paymentMethod
//     node = _wallet.node

//     tokenService = await TokenService.create(wallet, senderAccount)

//     const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
//       minter: senderAccount.getAddress(),
//       deployerAccount: senderAccount,
//     })
//     token = tokenContract.address
//     tokenArtifact = await contractService.getArtifactForContract("USDC")
//     tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

//     // console.log("token deployed paytoemail", token.toString())

//     TEST_TOKEN.address = token.toString()

//     // Mint enough tokens for the test
//     // We're using raw amount directly with useRawAmount=true
//     mint_amount = Number(1000000000000000000)

//     const backendUrl = "http://localhost:5020"
//     paylinkStorageClient = new PaylinkStorageClient(backendUrl)

//     paylinkService = new PaylinkService(
//       wallet,
//       senderAccount,
//       tokenService,
//       contractService,
//       undefined,
//       paylinkStorageClient,
//     )

//     const mint = await tokenService.mintToken(
//       senderAccount.getAddress(),
//       mint_amount.toString(),
//       Visibility.PRIVATE,
//       { userAccount: senderAccount, useRawAmount: true },
//     )

//     await mint.txPromise

//     const receiverSetup = await setupAdditionalPXE(node)
//     recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
//     receiverWallet = receiverSetup.wallet

//     // make new tokenService
//     receiverTokenService = await TokenService.create(receiverWallet, recipientAccount)

//     // register the token in the receiver pxe
//     await receiverWallet.pxe.registerContract({
//       instance: tokenInstance,
//       artifact: tokenArtifact,
//     })

//     // make new paylinkService
//     receiverPaylinkService = new PaylinkService(
//       receiverWallet,
//       recipientAccount,
//       receiverTokenService,
//       contractService, // is the same contract service ok?
//     )
//   })

//   it("deal with the input param", async () => {
//     // TODO: depending on the paylink type, we will need to deal with
//     // the input param differently for the paylink type
//     const input = { username: "niallinio" }
//     commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.twitterTLS, input)
//     expect(commitment).toBeDefined()
//   })

//   it("creates the paylink contract", async () => {
//     const paylinkParams = await paylinkService.createPaylinkContract(
//       {
//         amount: 1000000n,
//         hash: commitment,
//         token: token,
//         from_claimable: BigInt(Math.floor(Date.now() / 1000)),
//         until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
//       },
//       DEFAULT_CONTRACTS.twitterTLS,
//       { profile },
//     )

//     // generate the payment link
//     paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
//     expect(paymentLink).toBeDefined()
//   })

//   /////////////////// NEW PXE /////////////////////

//   it("parses the paylink url", async () => {
//     decryptedParams = await PaylinkService.parsePaylinkUrl(paymentLink)
//     expect(decryptedParams).toBeDefined()
//   })

//   it("checks if the paylink is claimed", async () => {
//     // reconstruct the contract address
//     const paylinkType = DEFAULT_CONTRACTS.twitterTLS
//     const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
//       paylinkType,
//       decryptedParams.initHash,
//       decryptedParams.secret,
//     )
//     console.log("isClaimed: ", isClaimed)
//     expect(isClaimed).toBe(false)
//   })

//   it("claims the paylink", async () => {
//     // Ideal Devex is that i just pass this in and it works.
//     attestationDataa = JSON.parse(JSON.stringify(attestation2))

//     const claimResult = await receiverPaylinkService.claimPaylink(
//       DEFAULT_CONTRACTS.twitterTLS,
//       decryptedParams,
//       attestationDataa,
//       { profile },
//     )

//     await claimResult.txHash
//     await claimResult.txPromise

//     console.log("claimResult: ", claimResult)

//     expect(claimResult).toBeDefined()
//   })

//   it("can refund during the grace period", async () => {
//     const input = { username: "niallinio" }
//     const commitment = await paylinkService.computeCommitmentHash(
//       DEFAULT_CONTRACTS.twitterTLS,
//       input,
//     )
//     expect(commitment).toBeDefined()
//     const twitterPaylinkParams = await paylinkService.createPaylinkContract(
//       {
//         amount: 1000000n,
//         hash: commitment,
//         token: token,
//         from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
//         until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
//       },
//       DEFAULT_CONTRACTS.twitterTLS,
//       { profile },
//     )
//     expect(twitterPaylinkParams).toBeDefined()

//     // balance before the refund
//     const balanceBefore = await tokenService.getPrivateBalance(senderAccount)
//     console.log("balanceBefore: ", balanceBefore)
//     expect(balanceBefore).toBeDefined()

//     // Attestation data for the (expected-to-fail) claim attempt; must be set here so this test
//     // is self-contained when run alone (e.g. with it.only)
//     const attestationForRefundTest = JSON.parse(JSON.stringify(attestation2))

//     // can do that the user cannot claim in this period
//     const claimResult = await receiverPaylinkService.claimPaylink(
//       DEFAULT_CONTRACTS.twitterTLS,
//       twitterPaylinkParams,
//       attestationForRefundTest,
//       { profile },
//     )

//     await expect(claimResult.txPromise).rejects.toThrow() // should throw because the claim window is not open

//     // they have to consume the note they created?
//     // refund the paylink
//     const refundResult = await paylinkService.refundPaylink(
//       DEFAULT_CONTRACTS.twitterTLS,
//       twitterPaylinkParams.secret,
//       twitterPaylinkParams.initHash,
//       twitterPaylinkParams.ciphertext,
//       new TxHash(Fr.fromString(twitterPaylinkParams.txHash)),
//       true,
//       {
//         profile: true,
//       },
//     )
//     expect(refundResult).toBeDefined()
//     await refundResult.txHash
//     await refundResult.txPromise
//     console.log("refundResult: ", refundResult)
//     expect(refundResult).toBeDefined()

//     // balance after the refund
//     const balanceAfter = await tokenService.getPrivateBalance(senderAccount)
//     console.log("balanceAfter: ", balanceAfter)
//     expect(balanceAfter).toBeGreaterThan(balanceBefore)
//   })

//   it("checks if the paylink is claimed after the claim", async () => {
//     // reconstruct the contract address
//     const paylinkType = DEFAULT_CONTRACTS.twitterTLS
//     const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
//       paylinkType,
//       decryptedParams.initHash,
//       decryptedParams.secret,
//     )
//     console.log("isClaimed: ", isClaimed)
//     expect(isClaimed).toBe(true)
//   })
// })
