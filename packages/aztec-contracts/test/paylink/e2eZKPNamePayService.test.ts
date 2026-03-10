// import { beforeAll, it, describe, expect } from "vitest"
// import {
//   RECEIVER_ACCOUNT_INDEX,
//   SENDER_ACCOUNT_INDEX,
//   DEFAULT_ACCOUNT_INDEX,
//   setupTest,
//   MINT_AMOUNT,
//   PAYLINK_SERVICE_URL,
//   TEST_TOKEN,
//   setupAdditionalPXE,
//   TEST_TOKEN_TYPE,
// } from "../utils"
// import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
// import {
//   ContractService,
//   DEFAULT_CONTRACTS,
//   sendEmptyTxs,
//   TokenService,
//   Visibility,
// } from "../../src"
// import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
// import { AztecAddress } from "@aztec/aztec.js/addresses"
// import { PaylinkParams, PaylinkService } from "../../src/services/PaylinkService"
// import { AztecNode } from "@aztec/aztec.js/node"
// import { PaylinkStorageClient } from "../../src/services/PaylinkStorageClient"
// import { TxHash } from "@aztec/stdlib/tx"
// import { Fr } from "@aztec/aztec.js/fields"
// import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
// import { bundleNameProofFromFixture } from "../fixtures/zkPassport/zkPassportFixtures"
// import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
// import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
// import { shouldProfile } from "../utils/testFlags.js"

// const profile = shouldProfile()

// describe("ZKP Name Paylink Service", () => {
//   let wallet: ObsidionWalletTest
//   let deployerAccount: BaseAccount
//   let senderAccount: BaseAccount
//   let recipientAccount: BaseAccount
//   let contractService: ContractService
//   let paymentMethod: SponsoredFeePaymentMethod
//   let token: AztecAddress
//   let tokenService: TokenService
//   let mint_amount: bigint
//   let node: AztecNode
//   let paylinkService: PaylinkService
//   let paylinkStorageClient: PaylinkStorageClient
//   let paymentLink: string
//   let decryptedParams: PaylinkParams
//   let registryAddress: AztecAddress
//   let receiverWallet: ObsidionWalletTest
//   let receiverTokenService: TokenService
//   let receiverPaylinkService: PaylinkService
//   let tokenInstance: ContractInstanceWithAddress
//   let tokenArtifact: ContractArtifact
//   let commitment: FieldLike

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

//     const tokenContract = await tokenService.deployToken(
//       TEST_TOKEN.name,
//       TEST_TOKEN.symbol,
//       TEST_TOKEN.decimals,
//       {
//         minter: senderAccount.getAddress(),
//         deployerAccount: senderAccount,
//       },
//     )
//     token = tokenContract.address
//     tokenArtifact = await contractService.getArtifactForContract(TEST_TOKEN_TYPE)
//     tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

//     TEST_TOKEN.address = token.toString()

//     mint_amount = MINT_AMOUNT

//     paylinkStorageClient = new PaylinkStorageClient(PAYLINK_SERVICE_URL)

//     // Use a random address as registry for testing
//     registryAddress = await AztecAddress.random()

//     paylinkService = new PaylinkService(
//       wallet,
//       senderAccount,
//       tokenService,
//       contractService,
//       registryAddress,
//       paylinkStorageClient,
//     )

//     const mint = await tokenService.mintToken(
//       senderAccount.getAddress(),
//       mint_amount.toString(),
//       Visibility.PRIVATE,
//       { userAccount: senderAccount, useRawAmount: true },
//     )

//     await mint.txPromise
//   })

//   it("computes the name commitment hash", async () => {
//     const input = { firstName: "John", lastName: "Smith" }
//     commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.zkpEscrow, input)
//     expect(commitment).toBeDefined()
//   })

//   it("creates the paylink contract", async () => {
//     const paylinkParams = await paylinkService.createPaylinkContract(
//       {
//         amount: 1000000n,
//         hash: commitment,
//         token: token,
//         registry_address: registryAddress,
//         from_claimable: BigInt(Math.floor(Date.now() / 1000)),
//         until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
//       },
//       DEFAULT_CONTRACTS.zkpEscrow,
//       { profile },
//     )

//     paymentLink = await paylinkService.generatePaymentLink(paylinkParams)
//     expect(paymentLink).toBeDefined()
//   })

//   it("parses the paylink url", async () => {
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
//     decryptedParams = await PaylinkService.parsePaylinkUrl(paymentLink)
//     expect(decryptedParams).toBeDefined()
//   })

//   it("checks if the paylink is claimed", async () => {
//     const paylinkType = DEFAULT_CONTRACTS.zkpEscrow
//     const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
//       paylinkType,
//       decryptedParams.initHash,
//       decryptedParams.secret,
//     )
//     console.log("isClaimed: ", isClaimed)
//     expect(isClaimed).toBe(false)
//   })

//   it("claims the paylink", async () => {
//     const { proof } = await bundleNameProofFromFixture()

//     const claimResult = await receiverPaylinkService.claimPaylink(
//       DEFAULT_CONTRACTS.zkpEscrow,
//       decryptedParams,
//       proof,
//       { profile },
//     )

//     await claimResult.txHash
//     await claimResult.txPromise

//     const result = await claimResult.txPromise
//     console.log("receipt status: ", result.receipt.status)

//     console.log("claimResult: ", claimResult)
//     expect(claimResult).toBeDefined()

//     await sendEmptyTxs(wallet, senderAccount, 1)

//     //check the receipt after the tx is mined
//     const receipt = await node.getTxReceipt(result.receipt.txHash)
//     console.log("receipt: ", receipt)
//     expect(receipt).toBeDefined()
//   })

//   // IDEA, if you prove it has been claimed, we can remove the paylink from the db.
//   it("checks if the paylink is claimed", async () => {
//     const paylinkType = DEFAULT_CONTRACTS.zkpEscrow
//     const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
//       paylinkType,
//       decryptedParams.initHash,
//       decryptedParams.secret,
//     )
//     console.log("isClaimed: ", isClaimed)
//     expect(isClaimed).toBe(true)
//   })
// })
