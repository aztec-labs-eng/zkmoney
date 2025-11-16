// //same as the happy path, but use two pxes

// import { beforeAll, it, describe, expect, afterAll } from "vitest"
// import {
//   AccountWalletWithSecretKey,
//   AztecAddress,
//   AztecNode,
//   BatchCall,
//   ContractArtifact,
//   createLogger,
//   createPXEClient,
//   deriveKeys,
//   Fr,
//   PXE,
// } from "@aztec/aztec.js"
// import { getInitialTestAccountsData } from "@aztec/accounts/testing"
// import { ContractInstanceWithAddress, PartialAddress } from "@aztec/stdlib/contract"
// import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
// import { poseidon2Hash } from "@zkpassport/poseidon2"
// import path from "path"
// import {
//   AccountEscrowContract,
//   EmailRegistryContract,
//   encodeJwtInput,
//   prepareJwtFromGoogle,
//   PublicKeyRegistry,
//   getSponsoredFeePaymentMethod,
//   SponsoredFeePaymentMethod,
//   TokenContract,
//   EmailRegistryService,
//   ContractService,
//   getSponsoredFPCAddress,
// } from "../../src"

// import {
//   setupFetchInterceptor,
//   restoreFetch,
//   generateJwks,
//   generateJwt,
//   loadKeyPairs,
//   createAccount,
//   createAztecNode,
//   deployToken,
//   getContractService,
// } from "../utils"

// const GOOGLE_CLIENT_ID =
//   process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
// const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

// //commands for two pxe

// describe("Account Escrow Contract Happy Path", () => {
//   let pxe1: PXE
//   let pxe2: PXE
//   let emailRegistryContract: EmailRegistryContract
//   let registryDeployer: AccountWalletWithSecretKey
//   let jwt: string
//   let publicKeyRegistry: PublicKeyRegistry
//   let emailRegistryService: EmailRegistryService
//   let emailRegistryAddress: AztecAddress
//   let processedJwt: any
//   let preEmailHash1: bigint
//   let sender: AccountWalletWithSecretKey
//   let receiver: AccountWalletWithSecretKey
//   let tokenOwner: AccountWalletWithSecretKey
//   let token: TokenContract
//   let logger = createLogger("escrow_ac_hp")
//   let mint_amount: bigint
//   let paymentMethod1: SponsoredFeePaymentMethod
//   let paymentMethod2: SponsoredFeePaymentMethod
//   let escrowContract: AccountEscrowContract
//   let send_amount: bigint
//   let escrowSecret: Fr
//   let escrowPartialAddress: PartialAddress
//   let tokenInstance: ContractInstanceWithAddress
//   let tokenArtifact: ContractArtifact
//   let emailRegistryInstance: ContractInstanceWithAddress
//   let wallets: AccountWalletWithSecretKey[]
//   let contractService: ContractService
//   let node: AztecNode

//   // let wallets: AccountWalletWithSecretKey[]
//   const MONEY = 1000000000000000000000000000

//   const { PXE_URL = "http://localhost:8080" } = process.env
//   const { PXE_URL2 = "http://localhost:8081" } = process.env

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

//     // Load keypairs and JWKS
//     const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
//     const keyPairs = loadKeyPairs(keyFilePath)
//     const jwks = generateJwks(keyPairs)
//     // Use the first key pair for signing
//     const signingKeyPair = keyPairs[0]
//     // Generate JWT tokens
//     jwt = generateJwt(jwtPayload1, signingKeyPair)

//     // Set up the fetch interceptor to intercept the google certs request
//     setupFetchInterceptor({
//       shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
//       mockResponse: jwks,
//       statusCode: 200,
//     })

//     pxe1 = createPXEClient(PXE_URL)
//     pxe2 = createPXEClient(PXE_URL2)
//     node = await createAztecNode(PXE_URL)

//     contractService = getContractService(pxe1, node)
//     paymentMethod1 = await getSponsoredFeePaymentMethod(pxe1)

//     // register sponsorred fpc into pxe2
//     const sponsoredFPCContractInstnace = await node.getContract(await getSponsoredFPCAddress())

//     if (!sponsoredFPCContractInstnace) {
//       throw new Error("Failed to get contract instance")
//     }

//     await pxe2.registerContract({
//       instance: sponsoredFPCContractInstnace,
//       artifact: SponsoredFPCContractArtifact,
//     })

//     paymentMethod2 = await getSponsoredFeePaymentMethod(pxe2)

//     wallets = await getDeployedTestAccountsWallets(pxe1)
//     registryDeployer = wallets[0]

//     const networkID = poseidon2Hash([BigInt(await pxe1.getBlockNumber())])

//     // Initialize EmailRegistryService for contract deployment and Google key management
//     emailRegistryService = new EmailRegistryService(
//       registryDeployer,
//       BACKEND_URL,
//       GOOGLE_CLIENT_ID,
//       networkID.toString(),
//     )

//     const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
//     emailRegistryContract = emailRegistry
//     emailRegistryAddress = emailRegistry.address
//     // Update Google public keys using the service
//     await emailRegistryService.addAudToContract()

//     emailRegistryInstance = await emailRegistryContract.instance

//     // Setup for JWT processing
//     publicKeyRegistry = new PublicKeyRegistry()
//     const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
//     processedJwt = processedJwt1.input
//     preEmailHash1 = processedJwt1.emailHash
//     const block1 = await pxe1.getBlockNumber()
//     console.log("block1", block1)

//     const { wallet: deployedAccountwallet } = await createAccount(pxe1)
//     sender = deployedAccountwallet

//     const { wallet: receiverwallet } = await createAccount(pxe2)
//     console.log("receiverwallet created on pxe2")
//     receiver = receiverwallet

//     const { wallet: tokenOwnerwallet } = await createAccount(pxe1)
//     tokenOwner = tokenOwnerwallet

//     const {
//       contract: TokenContract,
//       instance: tokenInstanceInstance,
//       artifact: tokenArtifactInstance,
//     } = await deployToken(tokenOwner, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe1)
//     token = TokenContract as unknown as TokenContract
//     tokenInstance = tokenInstanceInstance
//     tokenArtifact = tokenArtifactInstance

//     //mint tokens to the sender
//     mint_amount = 1000000n
//     const mintToSenderTx = await token
//       .withWallet(tokenOwner)
//       .methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount)
//       .send({ from: tokenOwner.getAddress(), fee: { paymentMethod: paymentMethod1 } })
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
//     escrowSecret = Fr.random()
//     const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys
//     send_amount = 1000n

//     const artifact = await contractService.getArtifactForContract("accountEscrow")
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

//     escrowPartialAddress = await escrowContract.partialAddress

//     // Register the contract account with PXE
//     await pxe1.registerAccount(escrowSecret, escrowPartialAddress)

//     // Create the transfer call
//     const transferMethod = token.methods.transfer_private_to_private(
//       sender.getAddress(),
//       escrowAddress,
//       send_amount,
//       0,
//     )

//     // Batch the deployment and transfer together
//     await new BatchCall(sender, [deployMethod, transferMethod])
//       .send({ from: sender.getAddress(), fee: { paymentMethod: paymentMethod1 } })
//       .wait()

//     // Check the balance of the sender
//     const senderBalance = await token
//       .withWallet(sender)
//       .methods.balance_of_private(sender.getAddress())
//       .simulate({ from: sender.getAddress() })

//     console.log("senderBalance", senderBalance)
//     expect(senderBalance).toBe(mint_amount - send_amount)
//   })

//   it("sender can claim the money from the escrow contract", async () => {
//     //this is all in the same pxe so we do not need to register the contract again

//     const accountEscrowArtifact = await contractService.getArtifactForContract("accountEscrow")

//     //register everything in the second pxe
//     await pxe2.registerAccount(escrowSecret, escrowPartialAddress)
//     await pxe2.registerContract({
//       instance: escrowContract.instance,
//       artifact: accountEscrowArtifact,
//     })

//     const emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
//     await pxe2.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
//     await pxe2.registerContract({
//       instance: emailRegistryInstance,
//       artifact: emailRegistryArtifact,
//     })

//     //check the balance of the contract
//     const contractBalance = await token
//       .withWallet(sender)
//       .methods.balance_of_private(escrowContract.address)
//       .simulate({ from: sender.getAddress() })
//     expect(contractBalance).toBe(send_amount)

//     //receiver calls the claim method
//     console.log("getting claim")
//     await pxe2.registerSender(sender.getAddress())
//     //!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!! we need to know who the sender is, this is probably the same for the other escrow
//     //for some intuition, these makes the paylink more desirable with all of it in there.

//     console.log("escrowContract.address", escrowContract.address)
//     const escrowInstanceReceiver = await AccountEscrowContract.at(
//       escrowContract.address,
//       accountEscrowArtifact,
//       receiver,
//     )

//     console.log("claim...")
//     const claimMethod = await escrowInstanceReceiver
//       .withWallet(receiver)
//       .methods.claim(encodeJwtInput(processedJwt), emailRegistryAddress)
//       .send({ from: receiver.getAddress(), fee: { paymentMethod: paymentMethod2 } })
//       .wait()
//     expect(claimMethod).toBeDefined()

//     //check the balance of the receiver
//     console.log("getting receiver balance")
//     const receiverBalance = await token
//       .withWallet(receiver)
//       .methods.balance_of_private(receiver.getAddress())
//       .simulate({ from: receiver.getAddress() })
//     console.log("receiverBalance", receiverBalance)
//     expect(receiverBalance).toBe(send_amount)
//   })
// })
