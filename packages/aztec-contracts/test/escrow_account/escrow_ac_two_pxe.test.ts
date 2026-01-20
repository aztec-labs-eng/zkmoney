//same as the happy path, but use two pxes
// Updated to use setupTest + setupAdditionalPXE pattern

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { ContractInstanceWithAddress, PartialAddress } from "@aztec/stdlib/contract"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  SendToEmailContract,
  EmailRegistryContract,
  encodeJwtInput,
  prepareJwtFromGoogle,
  PublicKeyRegistry,
  TokenContract,
  EmailRegistryService,
  ContractService,
  ObsidionWalletTest,
  DEFAULT_CONTRACTS,
} from "../../src"

import { restoreFetch, deployToken, setupTest, setupAdditionalPXE, TestSetupResult } from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys"
import { BatchCall, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { createLogger } from "@aztec/foundation/log"
import { ContractArtifact } from "@aztec/stdlib/abi"
import {
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  LONG_TIMEOUT,
  DEFAULT_MINT_AMOUNT,
  createJwtPayload,
  setupJwtMocking,
} from "./utils"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()

describe("Account Escrow Contract Two PXE", () => {
  // PXE 1 (Sender's PXE) - from setupTest
  let senderWallet: ObsidionWalletTest
  let senderOptions: SendInteractionOptions
  let contractService: ContractService
  let node: AztecNode

  // PXE 2 (Receiver's PXE) - from setupAdditionalPXE
  let receiverWallet: ObsidionWalletTest
  let receiverOptions: SendInteractionOptions

  // Accounts
  // PXE 1: Use single account (accounts[0]) for all operations
  let pxe1Account: AccountWithSecretKey
  // PXE 2: Use accounts[2] as receiver (accounts[0] = same as pxe1, accounts[1] not used)
  let receiver: AccountWithSecretKey

  // Contracts and state
  let emailRegistryContract: EmailRegistryContract
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let emailRegistryInstance: ContractInstanceWithAddress

  let token: TokenContract
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact

  let escrowContract: SendToEmailContract
  let escrowSecret: Fr
  let escrowPartialAddress: PartialAddress | undefined

  // JWT
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let processedJwt: any
  let preEmailHash1: bigint

  // Test values
  let send_amount: bigint

  const MONEY = DEFAULT_MINT_AMOUNT

  beforeAll(async () => {
    // Setup JWT mocking
    const jwtPayload = createJwtPayload()
    const { jwt: generatedJwt } = setupJwtMocking(jwtPayload)
    jwt = generatedJwt

    // Setup first PXE using setupTest
    console.log("\n=== Setting up Sender PXE using setupTest ===")
    const senderSetup = await setupTest()
    node = senderSetup.wallet.node
    contractService = senderSetup.contractService
    senderWallet = senderSetup.wallet
    senderOptions = {
      fee: { paymentMethod: senderSetup.sponsoredFeePaymentMethod },
      from: senderSetup.accounts[0].getAddress(),
    }
    pxe1Account = senderSetup.accounts[0]

    console.log("Sender PXE created")
    console.log("PXE 1 account (deployer/sender/tokenOwner):", pxe1Account.getAddress().toString())

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      senderWallet,
      pxe1Account,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("Email registry deployed at:", emailRegistryAddress.toString())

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

    // Deploy token
    const {
      contract: tokenContract,
      instance: tokenInstanceInstance,
      artifact: tokenArtifactInstance,
    } = await deployToken(
      senderWallet,
      pxe1Account.getAddress(),
      pxe1Account.getAddress(),
      BigInt(MONEY),
      logger,
      "Banana",
      "BAN",
      18n,
      senderOptions,
    )
    token = tokenContract as TokenContract
    tokenInstance = tokenInstanceInstance
    tokenArtifact = tokenArtifactInstance
    console.log("Token deployed at:", token.address.toString())
  }, LONG_TIMEOUT)

  // Restore the original fetch after all tests
  afterAll(async () => {
    restoreFetch()
    if (senderWallet) {
      await senderWallet.stop()
      console.log("Sender PXE stopped")
    }
    if (receiverWallet) {
      await receiverWallet.stop()
      console.log("Receiver PXE stopped")
    }
  })

  it(
    "sender sends money and deploys the escrow contract",
    async () => {
      escrowSecret = Fr.random()
      const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys
      send_amount = 1000n

      const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sendToEmail)

      // Initialize the deployment method
      const deployMethod = SendToEmailContract.deployWithPublicKeys(
        escrowPublicKeys,
        senderWallet,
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
      console.log("Escrow address:", escrowAddress.toString())

      escrowPartialAddress = await deployMethod.partialAddress
      if (!escrowPartialAddress) {
        throw new Error("Escrow partial address is undefined")
      }

      // Register the contract account with PXE
      await senderWallet.pxe.registerAccount(escrowSecret, escrowPartialAddress)

      // Create the transfer call
      const transferMethod = token.methods.transfer_private_to_private(
        pxe1Account.getAddress(),
        escrowAddress,
        send_amount,
        0,
      )

      // Batch the deployment and transfer together
      await new BatchCall(senderWallet, [deployMethod, transferMethod]).send(senderOptions).wait()

      // Check the balance of pxe1Account
      const senderBalance = await token
        .withWallet(senderWallet)
        .methods.balance_of_private(pxe1Account.getAddress())
        .simulate({ from: pxe1Account.getAddress() })

      console.log("pxe1Account balance after escrow deployment:", senderBalance)
      expect(senderBalance).toBe(MONEY - send_amount)
    },
    LONG_TIMEOUT,
  )

  it(
    "receiver can claim the money from the escrow contract",
    async () => {
      // Setup second PXE using setupAdditionalPXE
      console.log("\n=== Setting up Receiver PXE using setupAdditionalPXE ===")
      const receiverSetup = await setupAdditionalPXE(node)
      receiverWallet = receiverSetup.wallet
      receiver = receiverSetup.accounts[1]
      receiverOptions = {
        from: receiver.getAddress(),
        fee: { paymentMethod: receiverSetup.sponsoredFeePaymentMethod },
      }
      console.log("Receiver PXE created")
      console.log("Receiver on PXE 2:", receiver.getAddress().toString())

      const accountEscrowArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.sendToEmail,
      )

      if (!escrowPartialAddress) {
        throw new Error("Escrow partial address is undefined")
      }

      // Register everything in the second PXE (receiver's PXE)
      console.log("Registering contracts on receiver's PXE...")

      await receiverWallet.pxe.registerAccount(escrowSecret, escrowPartialAddress)

      const escrowInstance = await node.getContract(escrowContract.address)
      if (!escrowInstance) {
        throw new Error("Escrow contract instance not found")
      }
      await receiverWallet.pxe.registerContract({
        instance: escrowInstance,
        artifact: accountEscrowArtifact,
      })

      const emailRegistryArtifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.emailRegistry,
      )
      await receiverWallet.pxe.registerContract({
        instance: tokenInstance,
        artifact: tokenArtifact,
      })
      await receiverWallet.pxe.registerContract({
        instance: emailRegistryInstance,
        artifact: emailRegistryArtifact,
      })

      // Check the balance of the contract
      const contractBalance = await token
        .withWallet(senderWallet)
        .methods.balance_of_private(escrowContract.address)
        .simulate({ from: pxe1Account.getAddress() })
      expect(contractBalance).toBe(send_amount)
      console.log("Escrow contract balance:", contractBalance)

      // Register pxe1Account address on receiver's PXE
      // This is needed to properly resolve the sender's address
      await receiverWallet.pxe.registerSender(pxe1Account.getAddress())

      console.log("escrowContract.address", escrowContract.address)
      const escrowInstanceReceiver = SendToEmailContract.at(
        escrowContract.address,
        accountEscrowArtifact,
        receiverWallet,
      )

      console.log("Claiming payment...")
      const claimMethod = await escrowInstanceReceiver
        .withWallet(receiverWallet)
        .methods.claim(encodeJwtInput(processedJwt))
        .send(receiverOptions)
        .wait()
      expect(claimMethod).toBeDefined()
      console.log("Claim transaction hash:", claimMethod.txHash.toString())

      // Check the balance of the receiver
      console.log("Getting receiver balance...")
      const receiverBalance = await token
        .withWallet(receiverWallet)
        .methods.balance_of_private(receiver.getAddress())
        .simulate({ from: receiver.getAddress() })
      console.log("receiverBalance:", receiverBalance)
      expect(receiverBalance).toBe(send_amount)
    },
    LONG_TIMEOUT,
  )
})

const logger = createLogger("escrow_ac_two_pxe")
