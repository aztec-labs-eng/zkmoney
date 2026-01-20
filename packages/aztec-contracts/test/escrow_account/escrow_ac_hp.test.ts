// this is going to be a test for the send to email contract
//for the happy path, i will need to deploy the email registry to get the jwk_id and aud_hash in there first.

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  SendToEmailContract,
  EmailRegistryContract,
  ContractService,
  TokenContract,
  DEFAULT_CONTRACTS,
  ObsidionWalletTest,
  encodeJwtInput,
  prepareJwtFromGoogle,
} from "../../src"
import { restoreFetch, calculateTotalGates, deployToken } from "../utils"
import { BaseAccount } from "@aztec/aztec.js/account"
import { PublicKeyRegistry } from "../../src/email"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveKeys } from "@aztec/stdlib/keys"
import { BatchCall } from "@aztec/aztec.js/contracts"
import { createLogger } from "@aztec/foundation/log"
import { setupTest } from "../utils/helper.js"
import { PXE } from "@aztec/pxe/server"
import {
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  DEFAULT_MINT_AMOUNT,
  createJwtPayload,
  createSecondJwtPayload,
  setupJwtMocking,
} from "./utils"
import { shouldProfile } from "../utils/testFlags.js"

const profile = shouldProfile()

describe("Account Escrow Contract Happy Path", () => {
  let wallet: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let deployer: BaseAccount
  let pxe: PXE
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let preEmailHash1: bigint
  let sender: BaseAccount
  let receiver: BaseAccount
  let token: TokenContract
  let logger = createLogger("escrow_ac_hp")
  let mint_amount: bigint
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let escrowContract: SendToEmailContract
  let send_amount: bigint
  let contractService: ContractService
  let node: AztecNode

  const MONEY = DEFAULT_MINT_AMOUNT

  beforeAll(async () => {
    const {
      node: _node,
      pxe: _pxe,
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod,
    } = await setupTest()

    node = _node
    pxe = _pxe
    wallet = _wallet
    deployer = _accounts[0]
    sender = _accounts[1]
    receiver = _accounts[2]
    contractService = _contractService
    sponsoredFeePaymentMethod = _sponsoredFeePaymentMethod

    // Setup JWT payloads
    const jwtPayload1 = createJwtPayload()
    const jwtPayload2 = createSecondJwtPayload(jwtPayload1)

    // Setup JWT mocking and generate tokens
    const { jwt: generatedJwt, keyPairs } = setupJwtMocking(jwtPayload1)
    jwt = generatedJwt

    // Generate second JWT with same keypair
    const { generateJwt } = await import("../utils")
    jwt2 = generateJwt(jwtPayload2, keyPairs[0])

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      wallet,
      deployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    // Update Google public keys using the service
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const Jwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash1 = processedJwt1.emailHash
    processedJwt2 = Jwt2.input

    const { contract: tokenContract } = await deployToken(
      wallet,
      deployer.getAddress(),
      deployer.getAddress(),
      BigInt(MONEY),
      logger,
      "Banana",
      "BAN",
      18n,
      { from: deployer.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
    )
    token = tokenContract as TokenContract

    //mint tokens to the sender
    mint_amount = 1000000n
    await token.methods
      .mint_to_private(sender.getAddress(), mint_amount)
      .send({ from: deployer.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
      .wait()

    //check the balance of the sender
    const senderBalance = await token.methods
      .balance_of_private(sender.getAddress())
      .simulate({ from: deployer.getAddress() })
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("sender sends money and deploys the escrow contract", async () => {
    send_amount = 1000n
    const escrowSecret = Fr.random()
    const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys

    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.sendToEmail)

    console.log("deploying")
    // Initialize the deployment method
    const deployMethod = SendToEmailContract.deployWithPublicKeys(
      escrowPublicKeys,
      wallet,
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

    const partialAddress = await deployMethod.partialAddress
    if (!partialAddress) {
      throw new Error("Partial address is undefined")
    }

    // Register the contract account with PXE
    await wallet.pxe.registerAccount(escrowSecret, partialAddress)

    // Create the transfer call
    const transferMethod = token.methods.transfer_private_to_private(
      sender.getAddress(),
      escrowAddress,
      send_amount,
      0,
    )

    // Batch the deployment and transfer together
    await new BatchCall(wallet, [deployMethod, transferMethod])
      .send({ from: sender.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
      .wait()

    // Check the balance of the sender
    const senderBalance = await token.methods
      .balance_of_private(sender.getAddress())
      .simulate({ from: sender.getAddress() })

    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount - send_amount)
  })

  it("wrong person claim first, fails", async () => {
    //claim
    await expect(
      escrowContract.methods
        .claim(encodeJwtInput(processedJwt2))
        .send({ from: deployer.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
        .wait(),
    ).rejects.toThrow(
      "Assertion failed: Incorrect Email to Claim Payment 'note.emailhash == emailhash",
    )
  })

  it("sender can claim the money from the escrow contract", async () => {
    //this is all in the same pxe so we do not need to register the contract again

    //claim profile
    const claimProfile = await escrowContract.methods
      .claim(encodeJwtInput(processedJwt))
      .profile({ from: receiver.getAddress(), profileMode: "gates" })

    const claimTotalGates = calculateTotalGates(claimProfile)
    console.log("Claim total gates:", claimTotalGates)

    //receiver calls the claim method
    const claimMethod = await escrowContract.methods
      .claim(encodeJwtInput(processedJwt))
      .send({ from: receiver.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
      .wait()
    expect(claimMethod).toBeDefined()

    console.log("claimMethod", claimMethod)

    //check the balance of the receiver
    const receiverBalance = await token.methods
      .balance_of_private(receiver.getAddress())
      .simulate({ from: receiver.getAddress() })
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(send_amount)
  })

  it("cannot claim again", async () => {
    //claim profile
    await expect(
      escrowContract.methods
        .claim(encodeJwtInput(processedJwt))
        .send({ from: receiver.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
        .wait(),
      // ).rejects.toThrow("Assertion failed: Balance too low 'subtracted > 0")
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
    // This is with the change to singleprivatemutable and not nullify the note.
  })

  it.skip("refund the money to the sender", async () => {
    //sender balance before refund
    const senderBalanceBeforeRefund = await token.methods
      .balance_of_private(sender.getAddress())
      .simulate({ from: sender.getAddress() })
    console.log("senderBalanceBeforeRefund", senderBalanceBeforeRefund)

    //profile the refund
    const refundProfile = await escrowContract.methods
      .refund_deposit()
      .profile({ from: sender.getAddress(), profileMode: "gates" })
    console.log("refundProfile", refundProfile)
    const refundTotalGates = calculateTotalGates(refundProfile)
    console.log("Refund total gates:", refundTotalGates)

    //refund the money to the sender
    const refundMethod = await escrowContract.methods
      .refund_deposit()
      .send({ from: sender.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
      .wait()
    expect(refundMethod).toBeDefined()

    //check the balance of the sender
    const senderBalance = await token.methods
      .balance_of_private(sender.getAddress())
      .simulate({ from: sender.getAddress() })
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(senderBalanceBeforeRefund + send_amount)
  })

  it.skip("cannot refund again", async () => {
    //profile the refund
    await expect(
      escrowContract.methods
        .refund_deposit()
        .send({ from: sender.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
        .wait(),
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
  })

  it.skip("cannot claim after refund", async () => {
    //claim profile
    await expect(
      escrowContract.methods
        .claim(processedJwt)
        .send({ from: sender.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })
        .wait(),
    ).rejects.toThrow("Failed to get a note 'self.is_some()'")
  })
})
