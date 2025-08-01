import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { EmailRegistryContract } from "../../src/artifacts/index.js"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  createLogger,
  createPXEClient,
  deriveKeys,
  Fr,
  PXE,
} from "@aztec/aztec.js"
import { SANDBOX_URL } from "../utils/constants.js"
import { EmailRegistryService, ContractService } from "../../src/services"

import {
  PublicKeyRegistry,
  stringToFixedByteArray,
  bytesToFields,
  processAud,
  prepareJwtFromGoogle,
} from "../../src/email"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import {
  EscrowForSTSContract,
  EscrowForSTSContractArtifact,
} from "../../src/artifacts/EscrowForSTS.js"
import { createAccount, createAztecNode, deployToken } from "../helper.js"
import { setupFetchInterceptor } from "../utils/customizableFetchInterceptor.js"
import { TokenContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../../src/fee/sponsored_feepayment_method.js"

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"

const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

describe("STS Escrow", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let wallets: AccountWalletWithSecretKey[]
  let paymentMethod: SponsoredFeePaymentMethod
  let logger = createLogger("sts_escrow_test")
  let sts_escrow: EscrowForSTSContract
  let sender: AccountWalletWithSecretKey
  let receiver: AccountWalletWithSecretKey
  let tokenOwner: AccountWalletWithSecretKey
  let token: TokenContract
  //something about not being able to use test accounts, so i have to use obsidion deployer
  const MONEY = 1000000000000000000000000000
  let mint_amount: bigint
  let emailHash: bigint
  let depositAmount: bigint
  let jwt: string
  let emailRegistryService: EmailRegistryService
  let publicKeyRegistry: PublicKeyRegistry
  let processedJwt: any
  let contractService: ContractService
  let node: AztecNode

  beforeAll(async () => {
    //deploy the email registry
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
    pxe = await createPXEClient(SANDBOX_URL)
    node = await createAztecNode(SANDBOX_URL)
    contractService = await ContractService.getInstance(node, pxe, "sandbox")

    wallets = await getDeployedTestAccountsWallets(pxe)
    const escrowOwner = wallets[0]

    const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    emailRegistryService = new EmailRegistryService(
      escrowOwner,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    // wallets = await getDeployedTestAccountsWallets(pxe)
    // user = wallets[0]

    //token owner
    const { wallet: tokenOwnerWallet, secretKey: tokenOwnerSecret } = await createAccount(pxe)
    tokenOwner = tokenOwnerWallet

    //sender
    const { wallet: senderWallet, secretKey: senderSecret } = await createAccount(pxe)
    sender = senderWallet

    //receiver
    const { wallet: receiverWallet, secretKey: receiverSecret } = await createAccount(pxe)
    receiver = receiverWallet

    paymentMethod = await getSponsoredFeePaymentMethod(pxe)
    const escrowSecret = Fr.random()
    const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys

    const sts_escrow_deployment = await EscrowForSTSContract.deployWithPublicKeys(
      escrowPublicKeys,
      escrowOwner,
    )
    sts_escrow = await sts_escrow_deployment.send({ fee: { paymentMethod } }).deployed()
    const escrowPartialAddress = await sts_escrow.partialAddress

    if (!escrowPartialAddress) {
      throw new Error("Failed to get partial address")
    }

    await pxe.registerContract({
      instance: sts_escrow.instance,
      artifact: EscrowForSTSContractArtifact,
    })
    await pxe.registerAccount(escrowSecret, escrowPartialAddress)

    //deploy the token
    const {
      contract: TokenContract,
      instance: tokenInstance,
      artifact: tokenArtifact,
    } = await deployToken(tokenOwner, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe)
    token = TokenContract as unknown as TokenContract

    expect(sts_escrow.address).toBeDefined()
    expect(token.address).toBeDefined()

    mint_amount = 1000000n
    await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount)
      .send({ fee: { paymentMethod } })
      .wait()

    //check the balance of the sender
    const senderBalance = await token
      .withWallet(tokenOwner)
      .methods.balance_of_private(sender.getAddress())
      .simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount)

    const audHashFr = Fr.fromString(processAud(GOOGLE_CLIENT_ID))
    const add_aud = await sts_escrow
      .withWallet(escrowOwner)
      .methods.add_aud(audHashFr)
      .send({ fee: { paymentMethod } })
      .wait()
    console.log("add_aud", add_aud)

    await sendEmptyTxs(escrowOwner, pxe, 3)

    //check that the aud is in the contract
    const isAudInContract = await sts_escrow
      .withWallet(escrowOwner)
      .methods.is_aud_allowed(audHashFr)
      .simulate()
    console.log("isAudInContract", isAudInContract)
    expect(isAudInContract).toBe(true)

    const hashFields = await emailRegistryService.fetchGooglePublicKeys()
    for (const hash of hashFields) {
      const add_jwk = await sts_escrow
        .withWallet(escrowOwner)
        .methods.add_jwk(hash)
        .send({ fee: { paymentMethod } })
        .wait()
      console.log("add_jwk", add_jwk)
      //check that the jwk is in the contract
      await sendEmptyTxs(escrowOwner, pxe, 3)
      const isJwkInContract = await sts_escrow
        .withWallet(escrowOwner)
        .methods.is_valid_jwk(hash)
        .simulate()
      console.log("isJwkInContract", isJwkInContract)
      expect(isJwkInContract).toBe(true) //check that the jwk is in the contract
    }

    //await sent empty txs
    await sendEmptyTxs(escrowOwner, pxe, 3)

    publicKeyRegistry = new PublicKeyRegistry()
    const {
      input: processedJwt1,
      subHash: processedSubHash,
      emailHash: processedEmailHash,
    } = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt = processedJwt1
    // subHash = processedSubHash
    emailHash = processedEmailHash
  })

  it("sender can deposit to the escrow", async () => {
    depositAmount = 100n

    //will need an authwit for this action
    //authwit for the deposit contract to get the deposit from the sender

    const senderAuthwit = await sender.createAuthWit({
      caller: sts_escrow.address,
      action: token.methods.transfer_private_to_private(
        sender.getAddress(),
        sts_escrow.address,
        depositAmount,
        0,
      ),
    })

    const depositTx = await sts_escrow
      .withWallet(sender)
      .methods.deposit(depositAmount, emailHash, token.address)
      .with({ authWitnesses: [senderAuthwit] })
      .send({ fee: { paymentMethod } })
      .wait()
    console.log("depositTx", depositTx)

    //check the balance of the sender
    const senderBalance = await token
      .withWallet(sender)
      .methods.balance_of_private(sender.getAddress())
      .simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount - depositAmount)
  })

  it("receiver can claim the deposit", async () => {
    //the receiver will claim the deposit
    const claimTx = await sts_escrow
      .withWallet(receiver)
      .methods.claim(processedJwt)
      .send({ fee: { paymentMethod } })
      .wait()
    console.log("claimTx", claimTx)

    //check the balance of the receiver
    const receiverBalance = await token
      .withWallet(receiver)
      .methods.balance_of_private(receiver.getAddress())
      .simulate()
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(depositAmount)
  })

  it("cannot claim twice", async () => {
    //for this case, will need to have an assertion in the contract that there are no notes to be claimed.
    await expect(
      sts_escrow
        .withWallet(receiver)
        .methods.claim(processedJwt)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrowError("No notes to claim for this email hash")

    //check the balance of the receiver
    const receiverBalance = await token
      .withWallet(receiver)
      .methods.balance_of_private(receiver.getAddress())
      .simulate()
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(depositAmount)
  })

  it.skip("sender can deposit and then refund", async () => {
    // Use a different email hash for this test

    const refundAmount = 50n
    const mintAmount = 1000000n

    //new refunder wallet
    const { wallet: refunderWallet, secretKey: refunderSecret } = await createAccount(pxe)
    const refunder = refunderWallet

    //mint some tokens to the refunder
    const mintToRefunderTx = await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), refunder.getAddress(), mintAmount)
      .send({ fee: { paymentMethod } })
      .wait()

    // Create auth witness for deposit
    const refunderAuthwit = await refunder.createAuthWit({
      caller: sts_escrow.address,
      action: token.methods.transfer_private_to_private(
        refunder.getAddress(),
        sts_escrow.address,
        refundAmount,
        0,
      ),
    })

    // Deposit tokens
    const depositTx = await sts_escrow
      .withWallet(refunder)
      .methods.deposit(refundAmount, emailHash, token.address)
      .with({ authWitnesses: [refunderAuthwit] })
      .send({ fee: { paymentMethod } })
      .wait()

    console.log("Deposit for refund test:", depositTx)

    // Check sender balance after deposit
    const balanceAfterDeposit = await token
      .withWallet(refunder)
      .methods.balance_of_private(refunder.getAddress())
      .simulate()

    console.log("Sender balance after deposit:", balanceAfterDeposit)
    expect(balanceAfterDeposit).toBe(mint_amount - refundAmount)

    // Now refund the deposit
    const refundTx = await sts_escrow
      .withWallet(refunder)
      .methods.refund_deposit(emailHash)
      .send({ fee: { paymentMethod } })
      .wait()

    console.log("Refund transaction:", refundTx)

    // Check sender balance after refund
    const balanceAfterRefund = await token
      .withWallet(refunder)
      .methods.balance_of_private(refunder.getAddress())
      .simulate()

    console.log("Sender balance after refund:", balanceAfterRefund)
    expect(balanceAfterRefund).toBe(mint_amount)

    //receiver should not be able to claim the deposit
    await expect(
      sts_escrow
        .withWallet(receiver)
        .methods.claim(processedJwt)
        .send({ fee: { paymentMethod } })
        .wait(),
    ).rejects.toThrowError("No notes to claim for this email hash")
  })

  //need test with multipl accounts sending notes to same email.
  it.skip("multiple notes to email and claim", async () => {
    //create a new email
    const email3 = "test3@test.com"
    const email3Bytes = stringToFixedByteArray(email3, 20)
    const email3Fields = bytesToFields(email3Bytes)
    const email3Hash = poseidon2Hash(email3Fields)

    const mintAmount = 1000000n
    //sender 2
    const { wallet: sender2Wallet, secretKey: sender2Secret } = await createAccount(pxe)
    const sender2 = sender2Wallet

    console.log("checkpoint 1")

    //mint some tokens to the sender2
    const mintToSender2Tx = await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), sender2.getAddress(), mintAmount)
      .send({ fee: { paymentMethod } })
      .wait()

    console.log("checkpoint 2")
    const depositAmount = 100n

    //create auth witness for the deposit
    const sender2Authwit = await sender2.createAuthWit({
      caller: sts_escrow.address,
      action: token.methods.transfer_private_to_private(
        sender2.getAddress(),
        sts_escrow.address,
        depositAmount,
        0,
      ),
    })

    console.log("sender2Authwit")

    //deposit tokens
    const depositTx = await sts_escrow
      .withWallet(sender2)
      .methods.deposit(depositAmount, email3Hash, token.address)
      .with({ authWitnesses: [sender2Authwit] })
      .send({ fee: { paymentMethod } })
      .wait()

    console.log("sender 2 deposit tx")

    //sender 3
    const { wallet: sender3Wallet, secretKey: sender3Secret } = await createAccount(pxe)
    const sender3 = sender3Wallet

    //mint some tokens to the sender3
    const mintToSender3Tx = await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), sender3.getAddress(), mintAmount)
      .send({ fee: { paymentMethod } })
      .wait()

    //create auth witness for the deposit
    const sender3Authwit = await sender3.createAuthWit({
      caller: sts_escrow.address,
      action: token.methods.transfer_private_to_private(
        sender3.getAddress(),
        sts_escrow.address,
        depositAmount,
        0,
      ),
    })

    console.log("sender3Authwit")

    //deposit tokens
    const depositTx2 = await sts_escrow
      .withWallet(sender3)
      .methods.deposit(depositAmount, email3Hash, token.address)
      .with({ authWitnesses: [sender3Authwit] })
      .send({ fee: { paymentMethod } })
      .wait()

    console.log("sender 3 deposit tx")

    //receiver claims the deposit
    const claimTx = await sts_escrow
      .withWallet(receiver)
      .methods.claim(processedJwt)
      .send({ fee: { paymentMethod } })
      .wait()
    console.log("claimTx", claimTx)

    //check the balance of the receiver
    const receiverBalance = await token
      .withWallet(receiver)
      .methods.balance_of_private(receiver.getAddress())
      .simulate()
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(BigInt(2) * depositAmount)
  })

  //TODO: more tests with sending multiple notes to multiple emails and then claiming,
})
