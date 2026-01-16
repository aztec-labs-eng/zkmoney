//same as the happy path, but use two pxes

// TODO: This has not been Updated, 02/01/2026

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { ContractInstanceWithAddress, PartialAddress } from "@aztec/stdlib/contract"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import path from "path"
import {
  SendToEmailContract,
  EmailRegistryContract,
  encodeJwtInput,
  prepareJwtFromGoogle,
  PublicKeyRegistry,
  getSponsoredFeePaymentMethod,
  TokenContract,
  EmailRegistryService,
  ContractService,
  getSponsoredFPCAddress,
  ObsidionWalletTest,
} from "../../src"

import {
  setupFetchInterceptor,
  restoreFetch,
  generateJwks,
  generateJwt,
  loadKeyPairs,
  createAccount,
  createAztecNode,
  deployToken,
  getContractService,
  setupSandbox,
} from "../utils"
import { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys"
import { BatchCall, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { GasSettings } from "@aztec/stdlib/gas"
import { createLogger } from "@aztec/foundation/log"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { PXE } from "@aztec/pxe/server"

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

//commands for two pxe

describe("Account Escrow Contract Happy Path", () => {
  let pxe1: PXE
  let pxe2: PXE
  let aztecWallet1: ObsidionWalletTest
  let aztecWallet2: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let registryDeployer: BaseAccount
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let preEmailHash1: bigint
  let sender: AccountWithSecretKey
  let receiver: AccountWithSecretKey
  let tokenOwner: AccountWithSecretKey
  let token: TokenContract
  let logger = createLogger("escrow_ac_hp")
  let mint_amount: bigint
  let paymentMethod1: SponsoredFeePaymentMethod
  let paymentMethod2: SponsoredFeePaymentMethod
  let escrowContract: SendToEmailContract
  let send_amount: bigint
  let escrowSecret: Fr
  let escrowPartialAddress: PartialAddress | undefined
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let emailRegistryInstance: ContractInstanceWithAddress
  let contractService: ContractService
  let node: AztecNode
  let options: SendInteractionOptions

  // let wallets: AccountWalletWithSecretKey[]
  const MONEY = 1000000000000000000000000000n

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

    // Setup first PXE
    const setup1 = await setupSandbox(PXE_URL)
    pxe1 = setup1.pxe
    node = setup1.node
    paymentMethod1 = setup1.feePaymentMethod

    // Setup second PXE
    const setup2 = await setupSandbox(PXE_URL2)
    pxe2 = setup2.pxe
    paymentMethod2 = setup2.feePaymentMethod

    aztecWallet1 = new ObsidionWalletTest(pxe1, node)
    aztecWallet2 = new ObsidionWalletTest(pxe2, node)

    const accountData = await getInitialTestAccountsData()

    registryDeployer = await (
      await aztecWallet1.createSchnorrAccount(accountData[0].secret, accountData[0].salt)
    ).getAccount()

    contractService = await getContractService(aztecWallet1)

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await aztecWallet1.node.getCurrentBaseFees(),
    })

    options = {
      from: registryDeployer.getAddress(),
      fee: {
        gasSettings,
        paymentMethod: paymentMethod1,
      },
    }

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      aztecWallet1,
      registryDeployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryContract = emailRegistry
    emailRegistryAddress = emailRegistry.address
    // Update Google public keys using the service
    await emailRegistryService.addAudToContract()

    const emailRegistryInstanceData = await node.getContract(emailRegistryAddress)
    if (!emailRegistryInstanceData) {
      throw new Error("Email registry contract instance not found")
    }
    emailRegistryInstance = emailRegistryInstanceData

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash1 = processedJwt1.emailHash
    const block1 = await node.getBlockNumber()
    console.log("block1", block1)

    const { account: senderAccount } = await createAccount(aztecWallet1)
    sender = senderAccount

    const { account: receiverAccount } = await createAccount(aztecWallet2)
    console.log("receiver created on pxe2")
    receiver = receiverAccount

    const { account: tokenOwnerAccount } = await createAccount(aztecWallet1)
    tokenOwner = tokenOwnerAccount

    const tokenOwnerOptions = { ...options, from: tokenOwner.getAddress() }

    const {
      contract: tokenContract,
      instance: tokenInstanceInstance,
      artifact: tokenArtifactInstance,
    } = await deployToken(
      aztecWallet1,
      tokenOwner.getAddress(),
      tokenOwner.getAddress(),
      BigInt(MONEY),
      logger,
      "Banana",
      "BAN",
      18n,
      tokenOwnerOptions,
    )
    token = tokenContract as TokenContract
    tokenInstance = tokenInstanceInstance
    tokenArtifact = tokenArtifactInstance

    //mint tokens to the sender
    mint_amount = 1000000n
    const mintToSenderTx = await token
      .withWallet(aztecWallet1)
      .methods.mint_to_private(sender.getAddress(), mint_amount)
      .send({ from: tokenOwner.getAddress(), fee: { paymentMethod: paymentMethod1 } })
      .wait()

    //check the balance of the sender
    const senderBalance = await token
      .withWallet(aztecWallet1)
      .methods.balance_of_private(sender.getAddress())
      .simulate({ from: tokenOwner.getAddress() })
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

    const artifact = await contractService.getArtifactForContract("sendToEmail")
    // Initialize the deployment method
    const deployMethod = SendToEmailContract.deployWithPublicKeys(
      escrowPublicKeys,
      aztecWallet1,
      artifact,
      send_amount,
      preEmailHash1,
      token.address,
      emailRegistryAddress,
    )

    // Register the not-yet-deployed contract
    escrowContract = await deployMethod.register()

    // Get the address that the contract will have once deployed
    const escrowAddress = escrowContract.address

    escrowPartialAddress = await deployMethod.partialAddress
    if (!escrowPartialAddress) {
      throw new Error("Escrow partial address is undefined")
    }

    // Register the contract account with PXE
    await pxe1.registerAccount(escrowSecret, escrowPartialAddress)

    // Create the transfer call
    const transferMethod = token.methods.transfer_private_to_private(
      sender.getAddress(),
      escrowAddress,
      send_amount,
      0,
    )

    // Batch the deployment and transfer together
    await new BatchCall(aztecWallet1, [deployMethod, transferMethod])
      .send({ from: sender.getAddress(), fee: { paymentMethod: paymentMethod1 } })
      .wait()

    // Check the balance of the sender
    const senderBalance = await token
      .withWallet(aztecWallet1)
      .methods.balance_of_private(sender.getAddress())
      .simulate({ from: sender.getAddress() })

    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount - send_amount)
  })

  it("sender can claim the money from the escrow contract", async () => {
    //this is all in the same pxe so we do not need to register the contract again

    const accountEscrowArtifact = await contractService.getArtifactForContract("sendToEmail")

    if (!escrowPartialAddress) {
      throw new Error("Escrow partial address is undefined")
    }

    //register everything in the second pxe
    await pxe2.registerAccount(escrowSecret, escrowPartialAddress)
    const escrowInstance = await node.getContract(escrowContract.address)
    if (!escrowInstance) {
      throw new Error("Escrow contract instance not found")
    }
    await pxe2.registerContract({
      instance: escrowInstance,
      artifact: accountEscrowArtifact,
    })

    const emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
    await pxe2.registerContract({ instance: tokenInstance, artifact: tokenArtifact })
    await pxe2.registerContract({
      instance: emailRegistryInstance,
      artifact: emailRegistryArtifact,
    })

    //check the balance of the contract
    const contractBalance = await token
      .withWallet(aztecWallet1)
      .methods.balance_of_private(escrowContract.address)
      .simulate({ from: sender.getAddress() })
    expect(contractBalance).toBe(send_amount)

    //receiver calls the claim method
    console.log("getting claim")
    await pxe2.registerSender(sender.getAddress())
    //!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!! we need to know who the sender is, this is probably the same for the other escrow
    //for some intuition, these makes the paylink more desirable with all of it in there.

    console.log("escrowContract.address", escrowContract.address)
    const escrowInstanceReceiver = await SendToEmailContract.at(
      escrowContract.address,
      accountEscrowArtifact,
      aztecWallet2,
    )

    console.log("claim...")
    const claimMethod = await escrowInstanceReceiver
      .withWallet(aztecWallet2)
      .methods.claim(encodeJwtInput(processedJwt))
      .send({ from: receiver.getAddress(), fee: { paymentMethod: paymentMethod2 } })
      .wait()
    expect(claimMethod).toBeDefined()

    //check the balance of the receiver
    console.log("getting receiver balance")
    const receiverBalance = await token
      .withWallet(aztecWallet2)
      .methods.balance_of_private(receiver.getAddress())
      .simulate({ from: receiver.getAddress() })
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(send_amount)
  })
})
