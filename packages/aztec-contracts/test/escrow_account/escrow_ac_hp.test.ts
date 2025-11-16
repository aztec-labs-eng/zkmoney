// // this is going to be a test for the account escrow contract
// //for the happy path, i will need to deploy the email registry to get the jwk_id and aud_hash in there first.

// import { beforeAll, it, describe, expect, afterAll } from "vitest"
// import { getInitialTestAccountsData } from "@aztec/accounts/testing"
// import { poseidon2Hash } from "@zkpassport/poseidon2"
// import path from "path"
// import {
//   AccountEscrowContract,
//   EmailRegistryContract,
//   getSponsoredFeePaymentMethod,
//   ContractService,
//   TokenContract,
//   DEFAULT_CONTRACTS,
//   ObsidionWallet,
// } from "../../src"
// import {
//   SANDBOX_URL,
//   setupFetchInterceptor,
//   restoreFetch,
//   generateJwks,
//   generateJwt,
//   loadKeyPairs,
//   calculateTotalGates,
//   createAccount,
//   createAztecNode,
//   deployToken,
//   getContractService,
// } from "../utils"
// import { BaseAccount } from "@aztec/aztec.js/account"
// import { PublicKeyRegistry } from "../../src/email"
// import { EmailRegistryService } from "../../src/services/EmailRegistryService"
// import { AztecAddress } from "@aztec/stdlib/aztec-address"

// const GOOGLE_CLIENT_ID =
//   process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
// const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

// // pnpm test test/email/emailRegistry.test.ts

// describe("Account Escrow Contract Happy Path", () => {
//   let aztecWallet: ObsidionWallet
//   let emailRegistryContract: EmailRegistryContract
//   let registryDeployer: BaseAccount
//   let user: BaseAccount
//   let jwt: string
//   let jwt2: string
//   let publicKeyRegistry: PublicKeyRegistry
//   let emailRegistryService: EmailRegistryService
//   let emailRegistryAddress: AztecAddress
//   let processedJwt: any
//   let processedJwt2: any
//   let preEmailHash1: bigint
//   let preEmailHash2: bigint
//   let subHash: bigint
//   let subHash2: bigint
//   let sender: AccountWalletWithSecretKey
//   let receiver: AccountWalletWithSecretKey
//   let tokenOwner: AccountWalletWithSecretKey
//   let token: TokenContract
//   let logger = createLogger("escrow_ac_hp")
//   let mint_amount: bigint
//   let paymentMethod: SponsoredFeePaymentMethod
//   let escrowContract: AccountEscrowContract
//   let send_amount: bigint
//   let wallets: AccountWalletWithSecretKey[]
//   let contractService: ContractService
//   let node: AztecNode

//   // let wallets: AccountWalletWithSecretKey[]
//   const MONEY = 1000000000000000000000000000
//   const tokenType = "USDC"

//   beforeAll(async () => {
//     // JWT to sign
//     const now = Math.floor(Date.now() / 1000)
//     const jwtPayload1 = {
//       iat: now,
//       exp: now + 86400,
//       azp: "123456789-abc123.apps.googleusercontent.com",
//       picture: "https://obsidion.xyz/obsidion-logo.png",
//       jti: "abcdef123456789abcdef123456789abcdef1234",
//       iss: "https://accounts.google.com",
//       email_verified: true,
//       sub: "123456789",
//       aud: GOOGLE_CLIENT_ID,
//       email: "johnny@obsidion.xyz",
//       name: "Johnny Silverhand",
//       family_name: "Silverhand",
//       given_name: "Johnny",
//       nonce: "42",
//     }

//     const jwtPayload2 = {
//       ...jwtPayload1,
//       nonce: "69",
//       email: "goober@gmail.com",
//     }

//     // Load keypairs and JWKS
//     const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
//     const keyPairs = loadKeyPairs(keyFilePath)
//     const jwks = generateJwks(keyPairs)
//     // Use the first key pair for signing
//     const signingKeyPair = keyPairs[0]
//     // Generate JWT tokens
//     jwt = generateJwt(jwtPayload1, signingKeyPair)
//     jwt2 = generateJwt(jwtPayload2, signingKeyPair)

//     // Set up the fetch interceptor to intercept the google certs request
//     setupFetchInterceptor({
//       shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
//       mockResponse: jwks,
//       statusCode: 200,
//     })

//     pxe = createPXEClient(SANDBOX_URL)
//     node = await createAztecNode(SANDBOX_URL)
//     contractService = getContractService(pxe, node)

//     paymentMethod = await getSponsoredFeePaymentMethod(pxe)

//     wallets = await getDeployedTestAccountsWallets(pxe)
//     registryDeployer = wallets[0]

//     const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

//     // Initialize EmailRegistryService for contract deployment and Google key management
//     emailRegistryService = new EmailRegistryService(
//       registryDeployer,
//       BACKEND_URL,
//       GOOGLE_CLIENT_ID,
//       networkID.toString(),
//     )
//     // await emailRegistryService.initialize()
//     emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
//     emailRegistryAddress = emailRegistryContract.address
//     // Update Google public keys using the service
//     await emailRegistryService.addAudToContract()

//     // Setup for JWT processing
//     publicKeyRegistry = new PublicKeyRegistry()
//     const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
//     const Jwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
//     processedJwt = processedJwt1.input
//     preEmailHash1 = processedJwt1.emailHash
//     subHash = processedJwt1.subHash
//     processedJwt2 = Jwt2.input
//     preEmailHash2 = Jwt2.emailHash
//     subHash2 = Jwt2.subHash
//     const block1 = await pxe.getBlockNumber()
//     console.log("block1", block1)

//     const { wallet: deployedAccountwallet } = await createAccount(pxe)
//     sender = deployedAccountwallet

//     const { wallet: receiverwallet } = await createAccount(pxe)
//     receiver = receiverwallet

//     const { wallet: tokenOwnerwallet } = await createAccount(pxe)
//     tokenOwner = tokenOwnerwallet

//     const { contract: TokenContract } = await deployToken(
//       tokenOwner,
//       BigInt(MONEY),
//       logger,
//       "Banana",
//       "BAN",
//       18,
//       pxe,
//     )
//     token = TokenContract as TokenContract

//     //mint tokens to the sender
//     mint_amount = 1000000n
//     const mintToSenderTx = await token
//       .withWallet(tokenOwner)
//       .methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount)
//       .send({ from: tokenOwner.getAddress(), fee: { paymentMethod } })
//       .wait()

//     //check the balance of the sender
//     const senderBalance = await token
//       .withWallet(tokenOwner)
//       .methods.balance_of_private(sender.getAddress())
//       .simulate({ from: tokenOwner.getAddress() })
//     console.log("senderBalance", senderBalance)
//     expect(senderBalance).toBe(mint_amount)
//   })

//   // Restore the original fetch after all tests
//   afterAll(() => {
//     restoreFetch()
//   })

//   it("sender sends money and deploys the escrow contract", async () => {
//     send_amount = 1000n
//     const escrowSecret = Fr.random()
//     const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys

//     const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.accountEscrow)

//     console.log("deploying")
//     // Initialize the deployment method
//     const deployMethod = AccountEscrowContract.deployWithPublicKeys(
//       escrowPublicKeys,
//       sender,
//       artifact,
//       send_amount,
//       preEmailHash1,
//       token.address,
//     )

//     // Register the not-yet-deployed contract
//     escrowContract = await deployMethod.register()

//     // Get the address that the contract will have once deployed
//     const escrowAddress = escrowContract.address

//     const partialAddress = await escrowContract.partialAddress

//     // Register the contract account with PXE
//     await pxe.registerAccount(escrowSecret, partialAddress)

//     // Create the transfer call
//     const transferMethod = token.methods.transfer_private_to_private(
//       sender.getAddress(),
//       escrowAddress,
//       send_amount,
//       0,
//     )

//     // Batch the deployment and transfer together
//     await new BatchCall(sender, [deployMethod, transferMethod])
//       .send({ from: sender.getAddress(), fee: { paymentMethod } })
//       .wait()

//     // Check the balance of the sender
//     const senderBalance = await token
//       .withWallet(sender)
//       .methods.balance_of_private(sender.getAddress())
//       .simulate({ from: sender.getAddress() })

//     console.log("senderBalance", senderBalance)
//     expect(senderBalance).toBe(mint_amount - send_amount)
//   })

//   it("wrong person claim first, fails", async () => {
//     //new acocunt
//     const { wallet: wrongPerson, secretKey: wrongPersonSecretKey } = await createAccount(pxe)

//     //claim
//     await expect(
//       escrowContract
//         .withWallet(wrongPerson)
//         .methods.claim(encodeJwtInput(processedJwt2), emailRegistryAddress)
//         .send({ from: wrongPerson.getAddress(), fee: { paymentMethod } })
//         .wait(),
//     ).rejects.toThrow("Failed to get a note 'self.is_some()'")
//   })

//   it("sender can claim the money from the escrow contract", async () => {
//     //this is all in the same pxe so we do not need to register the contract again

//     //claim profile
//     const claimProfile = await escrowContract
//       .withWallet(receiver)
//       .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
//       .profile({ from: receiver.getAddress(), profileMode: "gates" })
//     console.log("claimProfile", claimProfile)
//     const claimTotalGates = calculateTotalGates(claimProfile)
//     console.log("Claim total gates:", claimTotalGates)

//     //receiver calls the claim method
//     const claimMethod = await escrowContract
//       .withWallet(receiver)
//       .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
//       .send({ from: receiver.getAddress(), fee: { paymentMethod } })
//       .wait()
//     expect(claimMethod).toBeDefined()

//     console.log("claimMethod", claimMethod)

//     //check the balance of the receiver
//     const receiverBalance = await token
//       .withWallet(receiver)
//       .methods.balance_of_private(receiver.getAddress())
//       .simulate({ from: receiver.getAddress() })
//     console.log("receiverBalance", receiverBalance)
//     expect(receiverBalance).toBe(send_amount)
//   })

//   it("cannot claim again", async () => {
//     //claim profile
//     await expect(
//       escrowContract
//         .withWallet(receiver)
//         .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
//         .send({ from: receiver.getAddress(), fee: { paymentMethod } })
//         .wait(),
//     ).rejects.toThrow("Failed to get a note 'self.is_some()'")
//   })

//   it.skip("refund the money to the sender", async () => {
//     //sender balance before refund
//     const senderBalanceBeforeRefund = await token
//       .withWallet(sender)
//       .methods.balance_of_private(sender.getAddress())
//       .simulate({ from: sender.getAddress() })
//     console.log("senderBalanceBeforeRefund", senderBalanceBeforeRefund)

//     //profile the refund
//     const refundProfile = await escrowContract
//       .withWallet(sender)
//       .methods.refund_deposit(preEmailHash1)
//       .profile({ from: sender.getAddress(), profileMode: "gates" })
//     console.log("refundProfile", refundProfile)
//     const refundTotalGates = calculateTotalGates(refundProfile)
//     console.log("Refund total gates:", refundTotalGates)

//     //refund the money to the sender
//     const refundMethod = await escrowContract
//       .withWallet(sender)
//       .methods.refund_deposit(preEmailHash1)
//       .send({ from: sender.getAddress(), fee: { paymentMethod } })
//       .wait()
//     expect(refundMethod).toBeDefined()

//     //check the balance of the sender
//     const senderBalance = await token
//       .withWallet(sender)
//       .methods.balance_of_private(sender.getAddress())
//       .simulate({ from: sender.getAddress() })
//     console.log("senderBalance", senderBalance)
//     expect(senderBalance).toBe(senderBalanceBeforeRefund + send_amount)
//   })

//   it.skip("cannot refund again", async () => {
//     //profile the refund
//     await expect(
//       escrowContract
//         .withWallet(sender)
//         .methods.refund_deposit(preEmailHash1)
//         .send({ from: sender.getAddress(), fee: { paymentMethod } })
//         .wait(),
//     ).rejects.toThrow("Failed to get a note 'self.is_some()'")
//   })

//   it.skip("cannot claim after refund", async () => {
//     //claim profile
//     await expect(
//       escrowContract
//         .withWallet(receiver)
//         .methods.claim(processedJwt, emailRegistryAddress)
//         .send({ from: sender.getAddress(), fee: { paymentMethod } })
//         .wait(),
//     ).rejects.toThrow("Failed to get a note 'self.is_some()'")
//   })
// })
