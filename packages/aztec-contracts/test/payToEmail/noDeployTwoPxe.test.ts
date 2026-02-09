//same as the happy path, but use two pxes
// Updated to use PayToEmailService pattern

import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  EmailRegistryContract,
  EmailRegistryService,
  TokenService,
  Visibility,
  ObsidionWalletTest,
  ContractName,
  ContractService,
  DEFAULT_CONTRACTS,
  SendToEmailContract,
  frArrayToBase64,
} from "../../src"
import { PTENoDeployService } from "../../src/services/PTENoDeploy"
import {
  restoreFetch,
  setupTest,
  setupAdditionalPXE,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  LONG_TIMEOUT,
  createJwtPayload,
  setupJwtMocking,
  shouldProfile,
} from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AztecNode } from "@aztec/aztec.js/node"
import { prepareJwtFromGoogle, PublicKeyRegistry } from "../../src/email"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractInstanceWithAddress, PartialAddress } from "@aztec/stdlib/contract"
import { MessageContext } from "@aztec/stdlib/logs"
import { deriveKeys } from "@aztec/stdlib/keys"

const profile = shouldProfile()

export type Asset = {
  name: string
  symbol: string
  address: string
  decimals: number
  tokenType: string
}

const DEFAULT_ACCOUNT_INDEX = 0
const SENDER_ACCOUNT_INDEX = 1
const RECEIVER_ACCOUNT_INDEX = 2

describe("Pay to Email Two PXE", () => {
  // PXE 1 (Sender's PXE) - from setupTest
  let senderWallet: ObsidionWalletTest
  let node: AztecNode

  // PXE 2 (Receiver's PXE) - from setupAdditionalPXE
  let receiverWallet: ObsidionWalletTest

  // Accounts
  // PXE 1: Use single account (accounts[0]) for all operations
  let senderAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  // PXE 2: Use accounts[1] as receiver
  let receiverAccount: AccountWithSecretKey

  // Services
  let senderTokenService: TokenService
  let senderPayToEmailService: PTENoDeployService
  let receiverTokenService: TokenService
  let receiverPayToEmailService: PTENoDeployService
  let emailRegistryService: EmailRegistryService

  // Contracts and state
  let emailRegistryContract: EmailRegistryContract
  let emailRegistryAddress: AztecAddress
  let tokenAddress: AztecAddress
  let contractService: ContractService

  // Escrow data from creation
  let payToEmailSecret: string
  let payToEmailPartialAddress: string
  let payToEmailSender: string
  let payToEmailToken: string
  let payToEmailInitHash: string
  let payToEmailClassID: string

  // JWT
  let jwt: string
  let publicKeyRegistry: PublicKeyRegistry
  let processedJwt: any
  let preEmailHash: bigint

  // MISC
  let escrowContractAddress: AztecAddress
  let messageContext: MessageContext
  let ciphertext: Fr[]

  // Test values
  const sendAmount = "1000" // Human-readable amount
  const tokenDecimals = 9
  const mintAmount = 1000000000000000000n // Large amount for testing

  let asset: Asset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: tokenDecimals,
    tokenType: "USDC",
  }

  beforeAll(async () => {
    // Setup JWT mocking
    const jwtPayload = createJwtPayload()
    const { jwt: generatedJwt } = setupJwtMocking(jwtPayload)
    jwt = generatedJwt

    // Setup first PXE using setupTest
    console.log("\n=== Setting up Sender PXE using setupTest ===")
    const senderSetup = await setupTest()
    node = senderSetup.wallet.node
    senderWallet = senderSetup.wallet
    deployerAccount = senderSetup.accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = senderSetup.accounts[SENDER_ACCOUNT_INDEX]
    contractService = senderSetup.contractService

    console.log("Sender PXE created")
    console.log("Deployer account:", deployerAccount.getAddress().toString())
    console.log("Sender account:", senderAccount.getAddress().toString())

    const networkID = poseidon2Hash([BigInt(await node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment
    emailRegistryService = new EmailRegistryService(
      senderWallet,
      deployerAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    console.log("Email registry deployed at:", emailRegistryAddress.toString())

    // Update Google public keys
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt = processedJwt1.input
    preEmailHash = processedJwt1.emailHash
    console.log("JWT processed, emailHash:", preEmailHash.toString())

    // Deploy token using TokenService
    senderTokenService = await TokenService.create(senderWallet, senderAccount)
    const tokenContract = await senderTokenService.deployToken("USDC", "USDC", tokenDecimals, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    tokenAddress = tokenContract.address
    asset.address = tokenAddress.toString()
    console.log("Token deployed at:", tokenAddress.toString())

    // Mint tokens to sender
    const mint = await senderTokenService.mintToken(
      tokenAddress,
      senderAccount.getAddress(),
      mintAmount.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )
    await mint.txPromise
    console.log("Tokens minted to sender")

    // Initialize PayToEmailService for sender
    senderPayToEmailService = new PTENoDeployService(
      senderWallet,
      senderAccount,
      senderTokenService,
      emailRegistryAddress,
    )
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
    "sender sends money and creates the pay to email contract",
    async () => {
      // Check initial balance
      const initialBalance = await senderTokenService.getPrivateBalance(
        tokenAddress,
        senderAccount.getAddress(),
      )
      console.log("Sender initial balance:", initialBalance.toString())

      const from_claimable = Math.floor(Date.now() / 1000)
      const until_claimable = Math.floor(Date.now() / 1000) + 90 // 90 seconds

      // Create pay to email using the service
      const payToEmailResult = await senderPayToEmailService.createPayToEmail(
        "johnny@obsidion.xyz",
        sendAmount,
        asset,
        from_claimable,
        until_claimable,
        { profile },
      )
        await payToEmailResult.txPromise

      ciphertext = payToEmailResult.ciphertext

      const ciphertextBase64 = frArrayToBase64(ciphertext)
      console.log("ciphertextBase64: ", ciphertextBase64)

      const txHash = TxHash.fromString(await payToEmailResult.txHash)
      const txEffectData = (await node.getTxEffect(txHash))!.data

      console.log("Token address:", tokenAddress.toString())
      console.log("SendToEmail address from result:", payToEmailResult.partialAddress)

      // recipient is the contract address of the escrow?
      const escrowContract = (await senderWallet.pxe.registerAccount(Fr.fromString(payToEmailResult.payToEmailSecret), Fr.fromString(payToEmailResult.partialAddress)))
      escrowContractAddress = escrowContract.address
      console.log("Escrow contract address:", escrowContractAddress.toString())

      messageContext = MessageContext.fromTxEffectAndRecipient(txEffectData, escrowContractAddress)
      console.log("messageContext: ", messageContext)


      // ok nice it works now.
      // we just need to do this to the user pxe, issue is the ciphertext is pretty big

      // get the event from the PXE

      // Store pay to email data for the claim test
      payToEmailSecret = payToEmailResult.payToEmailSecret
      payToEmailPartialAddress = payToEmailResult.partialAddress
      payToEmailSender = payToEmailResult.senderAddress
      payToEmailToken = payToEmailResult.tokenAddress
      payToEmailInitHash = payToEmailResult.initHash
      payToEmailClassID = payToEmailResult.classID // will be known

      console.log("Pay to email created successfully:", {
        payToEmailSecret: payToEmailSecret ? "provided" : "missing",
        payToEmailPartialAddress: payToEmailPartialAddress ? "provided" : "missing",
        payToEmailSender: payToEmailSender ? "provided" : "missing",
        payToEmailToken: payToEmailToken ? "provided" : "missing",
      })

      // Check sender's balance after pay to email creation
      const senderBalance = await senderTokenService.getPrivateBalance(
        tokenAddress,
        senderAccount.getAddress(),
      )
      console.log("Sender balance after pay to email:", senderBalance.toString())

      const expectedDeduction = BigInt(Number(sendAmount) * 10 ** asset.decimals)
      expect(senderBalance).toBe(initialBalance - expectedDeduction)
    },
    LONG_TIMEOUT,
  )

  it(
    "receiver can claim the money using PayToEmailService on second PXE",
    async () => {
      // Setup second PXE using setupAdditionalPXE
      console.log("\n=== Setting up Receiver PXE using setupAdditionalPXE ===")
      const directory = 'pxe-niall'
      const receiverSetup = await setupAdditionalPXE(node, true, directory)
      receiverWallet = receiverSetup.wallet
      receiverAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
      console.log("Receiver PXE created")
      console.log("Receiver account:", receiverAccount.getAddress().toString())

      // Create TokenService for receiver's PXE
      receiverTokenService = await TokenService.create(receiverWallet, receiverAccount)

      // register the token in the receiver pxe
      const tokenArtifact = await senderTokenService['contractService'].getArtifactForContract('USDC');
      const tokenInstance = await node.getContract(tokenAddress);

      if (tokenInstance) {
        await receiverWallet.pxe.registerContract({
          instance: tokenInstance,
          artifact: tokenArtifact
        });
      }

      // make sure the token is registered in the receiver pxe
      // await receiverWallet.registerContract(tokenAddress, tokenContractArtifact);
      await (receiverTokenService as any).registerContracts();

      // Create PayToEmailService for receiver's PXE
      receiverPayToEmailService = new PTENoDeployService(
        receiverWallet,
        receiverAccount,
        receiverTokenService,
        emailRegistryAddress,
      )

      // Skip if pay to email data is missing
      if (!payToEmailSecret || !payToEmailSender || !payToEmailPartialAddress || !payToEmailToken) {
        console.warn("Skipping claim test - missing pay to email parameters")
        return
      }
      const artifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.sendToEmail as ContractName,
      )

      const instance : ContractInstanceWithAddress = {
        currentContractClassId: Fr.fromString(payToEmailClassID),
        originalContractClassId: Fr.fromString(payToEmailClassID),
        initializationHash: Fr.fromString(payToEmailInitHash),
        publicKeys: (await deriveKeys(Fr.fromString(payToEmailSecret))).publicKeys,
        salt: new Fr(0n),
        deployer: AztecAddress.ZERO,
        version: 1,
        address: escrowContractAddress,
      }

      // register the contract in the receiver pxe
      await receiverWallet.registerContract(instance, artifact, Fr.fromString(payToEmailSecret));


      // discover the note?
      const someInstance = SendToEmailContract.at(escrowContractAddress, artifact, receiverWallet)
      const some = await someInstance.methods.process_message(ciphertext, messageContext.toNoirStruct()).simulate({ from: senderAccount.getAddress() })

      console.log("some: ", some)
      // should be able to discover the note now?


      const balanceBefore = await receiverTokenService.getPrivateBalance(
        tokenAddress,
        receiverAccount.getAddress(),
      )
      console.log("Receiver balance before claim:", balanceBefore.toString())
      expect(balanceBefore).toBe(0n)

      console.log("Claiming payment with pay to email data...")
      const claimResult = await receiverPayToEmailService.claimPayment(
        payToEmailSecret,
        payToEmailPartialAddress,
        payToEmailToken,
        payToEmailInitHash,
        payToEmailClassID,
        processedJwt,
        receiverAccount,
        { profile },
      )
      await claimResult.txPromise
      console.log("Payment claimed successfully, txHash:", await claimResult.txHash)

      // Check the receiver's balance
      const receiverBalance = await receiverTokenService.getPrivateBalance(
        tokenAddress,
        receiverAccount.getAddress(),
      )
      console.log("Receiver balance after claim:", receiverBalance.toString())

      const expectedAmount = BigInt(Number(sendAmount) * 10 ** asset.decimals)
      // Receiver should have at least the expected amount from the escrow
      expect(receiverBalance).toBeGreaterThanOrEqual(expectedAmount)
    },
    LONG_TIMEOUT,
  )

  // it("generate a payment link", async () => {
  //   const paymentLink = senderPayToEmailService.generatePaymentLink(
  //     payToEmailSecret,
  //     payToEmailSender,
  //     payToEmailInitHash,
  //     "1",
  //   )
  //   console.log("paymentLink: ", paymentLink)
  // })

  // it("exploration of the payment link", async () => {
  //   const paylink = "https://zk.money/paylink?1#secret=0x18039fd2380ccc11e99a8c198fe8fc19011ffdbdb1d9d629ecdd2bff5a9b9186&sender=0x0c28d3544b8c71648627c230b8e10ff7bdafb364957867473dbcf3c4f483b064&partial=0x059b997b4a196ad79729dd75f6f58c1fe98ba1088561b8b0779249fcd8726446"

  //   console.log("paylink: ", paylink)

  //   const compressed = PTENoDeployService.payinkExplore(paylink)

  //   console.log("compressed: ", `https://zk.money/paylink?1#${compressed}`)

  //   const decoded = PTENoDeployService.decodePaylink(compressed)
  //   console.log("decoded: ", decoded)
  // })
})
