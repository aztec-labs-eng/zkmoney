
//same as the happy path, but use two pxes

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { AccountEscrowContract, AccountEscrowContractArtifact, EmailRegistryContract } from "../../src/artifacts/index.js"
import { AccountWalletWithSecretKey, AztecAddress, BatchCall, ContractArtifact, createLogger, createPXEClient, DeployMethod, deriveKeys, Fr, PXE, SponsoredFeePaymentMethod } from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
} from "../../src/email/utils.js"
import { PublicKeyRegistry, EmailRegistryService } from "../../src/email"
import { sendEmptyTxs } from "../../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { setupFetchInterceptor, restoreFetch } from "../utils/customizableFetchInterceptor"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { createAccount, deployToken } from "../helper.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { getSponsoredFeePaymentMethod } from "../../src/fee/sponsored_feepayment_method.js"
import { computePartialAddress, ContractInstanceWithAddress, PartialAddress } from "@aztec/stdlib/contract"

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

// pnpm test test/email/emailRegistry.test.ts

describe("Account Escrow Contract Happy Path", () => {
  let pxe1: PXE
  let pxe2: PXE
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: AccountWalletWithSecretKey
  let user: AccountWalletWithSecretKey
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let preEmailHash1: bigint
  let subHash: bigint
  let sender: AccountWalletWithSecretKey
  let receiver: AccountWalletWithSecretKey
  let tokenOwner: AccountWalletWithSecretKey
  let token: TokenContract
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let logger = createLogger("escrow_ac_hp")
  let mint_amount: bigint
  let paymentMethod1: SponsoredFeePaymentMethod
  let paymentMethod2: SponsoredFeePaymentMethod
  let escrowContract: AccountEscrowContract
  let send_amount: bigint
  let escrowSecret: Fr
  let escrowPartialAddress: PartialAddress
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let emailRegistryInstance: ContractInstanceWithAddress


  // let wallets: AccountWalletWithSecretKey[]
  const MONEY = 1000000000000000000000000000

  const { PXE_URL = "http://localhost:8080" } = process.env
  const { PXE_URL2 = "http://localhost:8081" } = process.env


  beforeAll(async () => {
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

    pxe1 = createPXEClient(PXE_URL)
    pxe2 = createPXEClient(PXE_URL2)
    // registryDeployer = await createAccount(pxe)
    // user = await createAccount(pxe)
    // wallets = await getDeployedTestAccountsWallets(pxe)
    paymentMethod1 = await getSponsoredFeePaymentMethod(pxe1)
    paymentMethod2 = await getSponsoredFeePaymentMethod(pxe2)


    const {wallet: registryDeployerwallet, secretKey: registryDeployerSecretKey} = await createAccount(pxe1)
    registryDeployer = registryDeployerwallet

    // jwt = process.env.JWT!
    // jwt2 = process.env.JWT2!
    // console.log("jwt", jwt)
    // console.log("jwt2", jwt2)

    const networkID = poseidon2Hash([BigInt(await pxe1.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      registryDeployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      undefined,
      paymentMethod1,
    )

    // await emailRegistryService.initialize()
    // emailRegistryContract = await emailRegistryService.getOrDeployContract()
    // emailRegistryAddress = emailRegistryContract.address
    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryContract = emailRegistry
    emailRegistryAddress = emailRegistry.address
    // Update Google public keys using the service
    // await emailRegistryService.updateContractJWK_ID(emailRegistryContract)
    await emailRegistryService.addAudToContract()

    emailRegistryInstance = await emailRegistryContract.instance

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash1 = processedJwt1.emailHash
    subHash = processedJwt1.subHash
    const block1 = await pxe1.getBlockNumber()
    console.log("block1", block1)

    calculatedSubHash = subHash.toString()
    subHashBigInt = BigInt(subHash)

    await sendEmptyTxs(registryDeployer!, pxe1, 4)



    const {wallet: deployedAccountwallet, secretKey: deployedAccountSecretKey} = await createAccount(pxe1)
    sender = deployedAccountwallet

    const {wallet: receiverwallet, secretKey: receiverSecretKey} = await createAccount(pxe2)
    console.log("receiverwallet created on pxe2")
    receiver = receiverwallet

    const {wallet: tokenOwnerwallet, secretKey: tokenOwnerSecretKey} = await createAccount(pxe1)
    tokenOwner = tokenOwnerwallet

    const { contract: TokenContract, instance: tokenInstanceInstance, artifact: tokenArtifactInstance } = await deployToken(tokenOwner, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe1)
    token = TokenContract
    tokenInstance = tokenInstanceInstance
    tokenArtifact = tokenArtifactInstance

    //mint tokens to the sender
    mint_amount = 1000000n
    const mintToSenderTx = await token.withWallet(tokenOwner).methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount).send({ fee: { paymentMethod: paymentMethod1 } }).wait();
    
    //check the balance of the sender
    const senderBalance = await token.withWallet(tokenOwner).methods.balance_of_private(sender.getAddress()).simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("sender sends money and deploys the escrow contract", async () => {
    escrowSecret = Fr.random()
    const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys
    send_amount = 1000n

    // Initialize the deployment method
    const deployMethod = AccountEscrowContract.deployWithPublicKeys(
      escrowPublicKeys,
      sender,
      send_amount,
      preEmailHash1,
      token.address
    )

    // Register the not-yet-deployed contract
    escrowContract = await deployMethod.register()
    
    // Get the address that the contract will have once deployed
    const escrowAddress = escrowContract.address

    escrowPartialAddress = await escrowContract.partialAddress
    
    // Register the contract account with PXE
    await pxe1.registerAccount(escrowSecret, escrowPartialAddress)
    
    // Create the transfer call
    const transferMethod = token.methods.transfer_in_private(
      sender.getAddress(), 
      escrowAddress, 
      send_amount, 
      0
    )
    
    // Batch the deployment and transfer together
    await new BatchCall(sender, [deployMethod, transferMethod])
      .send({ fee: { paymentMethod: paymentMethod1 } })
      .wait()
    
    // Check the balance of the sender
    const senderBalance = await token.withWallet(tokenOwner).methods
      .balance_of_private(sender.getAddress())
      .simulate()
      
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount - send_amount)
  })

  it("sender can claim the money from the escrow contract", async () => {
    //this is all in the same pxe so we do not need to register the contract again

    //register everything in the second pxe
    await pxe2.registerAccount(escrowSecret, escrowPartialAddress)
    await pxe2.registerContract({ instance: escrowContract.instance, artifact: AccountEscrowContract.artifact })
    await pxe2.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
    await pxe2.registerContract({ instance: emailRegistryInstance, artifact: EmailRegistryContract.artifact })

    //check the balance of the contract
    const contractBalance = await token.methods.balance_of_private(escrowContract.address).simulate()
    expect(contractBalance).toBe(send_amount)


    //receiver calls the claim method
    console.log("getting claim")
    await pxe2.registerSender(sender.getAddress())
    //!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!! we need to know who the sender is, this is probably the same for the other escrow
    //for some intuition, these makes the paylink more desirable with all of it in there.

    const escrowInstanceReceiver = await AccountEscrowContract.at(escrowContract.address, receiver)

    const claimMethod = await escrowInstanceReceiver.methods.claim(processedJwt, emailRegistryAddress).send({ fee: { paymentMethod: paymentMethod2 } }).wait();
    expect(claimMethod).toBeDefined()


    //check the balance of the receiver
    console.log("getting receiver balance")
    const receiverBalance = await token.withWallet(receiver).methods.balance_of_private(receiver.getAddress()).simulate()
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(send_amount)

    });

})