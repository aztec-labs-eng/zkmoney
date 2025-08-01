import { beforeAll, it, describe, expect } from "vitest"
import { AccountEscrowContract, EmailRegistryContract } from "../../src/artifacts/index.js"
import {
  AccountWalletWithSecretKey,
  AztecNode,
  ContractArtifact,
  ContractInstanceWithAddress,
  createLogger,
  createPXEClient,
  deriveKeys,
  Fr,
  PartialAddress,
  PXE,
} from "@aztec/aztec.js"

import { PublicKeyRegistry, processAud, prepareJwtFromGoogle } from "../../src/email"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import {
  EscrowForSTSContract,
  EscrowForSTSContractArtifact,
} from "../../src/artifacts/EscrowForSTS.js"
import { createAccount, createAztecNode, deployToken } from "../helper.js"
import {
  getSponsoredFeePaymentMethod,
  getSponsoredFPCAddress,
  SponsoredFeePaymentMethod,
} from "../../src/fee/index.js"
import { setupFetchInterceptor } from "../utils/customizableFetchInterceptor.js"
import { NotesFilter, UniqueNote } from "@aztec/stdlib/note"
import { sendEmptyTxs } from "../../src/utils/index.js"
import { TokenContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
import { EmailRegistryService } from "../../src/services/EmailRegistryService.js"
import { ContractService } from "../../src/services/ContractService.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"

const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

//PXE config to get this to work
//PXE_PROVER_ENABLED=none aztec start --sandbox
//PXE_PROVER_ENABLED=none aztec start --pxe --port 8081 --pxe.nodeUrl=http://localhost:8080 --l1-rpc-urls=[http://localhost:8545]

describe("STS Escrow", () => {
  let pxe1: PXE
  let pxe2: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let wallets: AccountWalletWithSecretKey[]
  let paymentMethod1: SponsoredFeePaymentMethod
  let paymentMethod2: SponsoredFeePaymentMethod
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
  let escrowSecret: Fr
  let escrowPartialAddress: PartialAddress
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let escrowContract: AccountEscrowContract
  let jwtPayload1: any
  let signingKeyPair: any
  let contractService: ContractService
  let node: AztecNode

  const { PXE_URL = "http://localhost:8080" } = process.env
  const { PXE_URL2 = "http://localhost:8081" } = process.env

  beforeAll(async () => {
    //deploy the email registry
    const now = Math.floor(Date.now() / 1000)

    jwtPayload1 = {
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
    signingKeyPair = keyPairs[0]
    // Generate JWT tokens
    jwt = generateJwt(jwtPayload1, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })
    pxe1 = await createPXEClient(PXE_URL)
    pxe2 = await createPXEClient(PXE_URL2)
    node = await createAztecNode(PXE_URL)

    contractService = ContractService.getInstance(node, pxe1, "sandbox")

    const { wallet: newWallet, secretKey: newSecret } = await createAccount(pxe1)
    const escrowOwner = newWallet

    const networkID = poseidon2Hash([BigInt(await pxe1.getBlockNumber())])

    emailRegistryService = new EmailRegistryService(
      escrowOwner,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
      undefined,
    )

    // wallets = await getDeployedTestAccountsWallets(pxe)
    // user = wallets[0]

    //token owner
    const { wallet: tokenOwnerWallet, secretKey: tokenOwnerSecret } = await createAccount(pxe1)
    tokenOwner = tokenOwnerWallet

    //sender
    const { wallet: senderWallet, secretKey: senderSecret } = await createAccount(pxe1)
    sender = senderWallet

    //receiver
    const { wallet: receiverWallet, secretKey: receiverSecret } = await createAccount(pxe2)
    receiver = receiverWallet

    paymentMethod1 = await getSponsoredFeePaymentMethod(pxe1)

    // register sponsorred fpc into pxe2
    const sponsoredFPCContractInstnace = await node.getContract(await getSponsoredFPCAddress())

    if (!sponsoredFPCContractInstnace) {
      throw new Error("Failed to get contract instance")
    }

    await pxe2.registerContract({
      instance: sponsoredFPCContractInstnace,
      artifact: SponsoredFPCContractArtifact,
    })

    paymentMethod2 = await getSponsoredFeePaymentMethod(pxe2)
    escrowSecret = Fr.random()
    const escrowPublicKeys = (await deriveKeys(escrowSecret)).publicKeys

    const sts_escrow_deployment = await EscrowForSTSContract.deployWithPublicKeys(
      escrowPublicKeys,
      escrowOwner,
    )
    sts_escrow = await sts_escrow_deployment
      .send({ fee: { paymentMethod: paymentMethod1 } })
      .deployed()
    escrowPartialAddress = await sts_escrow.partialAddress

    if (!escrowPartialAddress) {
      throw new Error("Failed to get partial address")
    }

    await pxe1.registerContract({
      instance: sts_escrow.instance,
      artifact: EscrowForSTSContractArtifact,
    })
    await pxe1.registerAccount(escrowSecret, escrowPartialAddress)

    //deploy the token
    const {
      contract: TokenContract,
      instance: tokenInstanceInstance,
      artifact: tokenArtifactInstance,
    } = await deployToken(tokenOwner, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe1)
    token = TokenContract as TokenContract
    tokenInstance = tokenInstanceInstance
    tokenArtifact = tokenArtifactInstance

    expect(sts_escrow.address).toBeDefined()
    expect(token.address).toBeDefined()

    mint_amount = 1000000n
    const mintToSenderTx = await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount)
      .send({ fee: { paymentMethod: paymentMethod1 } })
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
      .send({ fee: { paymentMethod: paymentMethod1 } })
      .wait()
    console.log("add_aud", add_aud)

    // await sendEmptyTxs(escrowOwner, pxe1, 3)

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
        .send({ fee: { paymentMethod: paymentMethod1 } })
        .wait()
      console.log("add_jwk", add_jwk)
      //check that the jwk is in the contract
      // await sendEmptyTxs(escrowOwner, pxe1, 3)
      const isJwkInContract = await sts_escrow
        .withWallet(escrowOwner)
        .methods.is_valid_jwk(hash)
        .simulate()
      console.log("isJwkInContract", isJwkInContract)
      expect(isJwkInContract).toBe(true) //check that the jwk is in the contract
    }

    //await sent empty txs
    // await sendEmptyTxs(escrowOwner, pxe1, 3)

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
      .send({ fee: { paymentMethod: paymentMethod1 } })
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

  it("can see the notes associated with the escrow", async () => {
    await pxe2.registerAccount(escrowSecret, escrowPartialAddress)
    await pxe2.registerContract({
      instance: sts_escrow.instance,
      artifact: EscrowForSTSContractArtifact,
    })
    await pxe2.registerContract({ instance: tokenInstance, artifact: tokenArtifact })

    const notefilter: NotesFilter = {
      scopes: [sts_escrow.address],
    }
    const notes: UniqueNote[] = await pxe1.getNotes(notefilter)
    console.log("notes in pxe1", notes)
    console.log("notes in pxe1", notes[0].note)

    const notes2 = await pxe2.getNotes(notefilter)
    console.log("notes in pxe2 without sender", notes2)

    await pxe2.registerSender(sender.getAddress())
    const notes3 = await pxe2.getNotes(notefilter)
    console.log("notes in pxe2 with sender", notes3)
  })

  it("third account queries contract to get notes", async () => {
    //this is for testing more than anything
    const { wallet: snooper, secretKey: snooperSecret } = await createAccount(pxe2)
    try {
      const jwtPayload3 = {
        ...jwtPayload1,
        nonce: "69",
        email: "goober@gmail.com",
      }
      jwt = generateJwt(jwtPayload3, signingKeyPair)
      const {
        input: processedJwt3,
        subHash: processedSubHash,
        emailHash: processedEmailHash,
      } = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

      // Convert all string types to BigInt and arrays to the expected type
      const jwtInput = {
        header_and_payload: {
          storage: processedJwt3.header_and_payload.storage.map((n) => Number(n)),
          len: Number(processedJwt3.header_and_payload.len),
        },
        payload_json: processedJwt3.payload_json.map((n) => Number(n)),
        signature_limbs: processedJwt3.signature_limbs.map((s) => BigInt(s)),
        jwt_iat: Number(processedJwt3.jwt_iat),
        public_key_e: BigInt(processedJwt3.public_key_e),
        public_key_limbs: processedJwt3.public_key_limbs.map((s) => BigInt(s)),
        public_key_redc_limbs: processedJwt3.public_key_redc_limbs.map((s) => BigInt(s)),
        jwk_id: BigInt(processedJwt3.jwk_id),
        jwt_nonce: processedJwt3.jwt_nonce.map((n) => Number(n)),
        email_bytes: Array.from(processedJwt3.email_bytes).map((n) => Number(n)),
      }

      const claimTx = await sts_escrow
        .withWallet(snooper)
        .methods.claim(jwtInput)
        .send({ fee: { paymentMethod: paymentMethod2 } })
        .wait()
    } catch (error) {
      console.log("error", error)
    }

    const notefilter: NotesFilter = {
      scopes: [sts_escrow.address],
    }
    const notes4: UniqueNote[] = await pxe2.getNotes(notefilter)
    console.log("notes in pxe2 with snooper", notes4)
    console.log("notes in pxe2 with snooper", notes4[0].note)

    //process the notes
    const processedNote = {
      note: {
        items: notes4[0].note.items.map((item) => item.toString()),
      },
      recipient: notes4[0].recipient.toString(),
      contractAddress: notes4[0].contractAddress.toString(),
      storageSlot: notes4[0].storageSlot.toString(),
      txHash: notes4[0].txHash.toString(),
      nonce: notes4[0].noteNonce.toString(),
    }

    // Extract STSNote fields from items array
    const stsNote = {
      emailhash: processedNote.note.items[0],
      amount: BigInt(processedNote.note.items[1]),
      token: processedNote.note.items[2],
      sender: processedNote.note.items[3],
      owner: processedNote.note.items[4],
      randomness: processedNote.note.items[5],
    }

    console.log("Processed unique note:", processedNote)
    console.log("STS Note fields:")
    console.log("- emailhash:", stsNote.emailhash)
    console.log("- amount:", stsNote.amount.toString())
    console.log("- token:", stsNote.token)
    console.log("- sender:", stsNote.sender)
    console.log("- owner:", stsNote.owner)

    // Verify the note contains the expected values
    const expectations = {
      emailHashMatches: stsNote.emailhash.toString() === emailHash.toString(),
      amountMatches: stsNote.amount.toString() === depositAmount.toString(),
      tokenMatches: stsNote.token.toString() === token.address.toString(),
      senderMatches: stsNote.sender.toString() === sender.getAddress().toString(),
      ownerMatches: stsNote.owner.toString() === sts_escrow.address.toString(),
    }

    console.log("\nVerification results:")
    console.log("- Email hash matches:", expectations.emailHashMatches)
    console.log(
      "- Amount matches:",
      expectations.amountMatches,
      `(${stsNote.amount} vs expected ${depositAmount})`,
    )
    console.log("- Token address matches:", expectations.tokenMatches)
    console.log("- Sender address matches:", expectations.senderMatches)
    console.log("- Owner (escrow) address matches:", expectations.ownerMatches)

    // Add assertions to validate the note content
    expect(expectations.emailHashMatches).toBe(true)
    expect(expectations.amountMatches).toBe(true)
    expect(expectations.tokenMatches).toBe(true)
    expect(expectations.senderMatches).toBe(true)
    expect(expectations.ownerMatches).toBe(true)
  })

  it("receiver can claim the deposit on pxe2", async () => {
    //the receiver will claim the deposit
    const claimTx = await sts_escrow
      .withWallet(receiver)
      .methods.claim(processedJwt)
      .send({ fee: { paymentMethod: paymentMethod2 } })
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

  it.skip("cannot claim twice", async () => {
    //for this case, will need to have an assertion in the contract that there are no notes to be claimed.
    await expect(
      sts_escrow
        .withWallet(receiver)
        .methods.claim(processedJwt)
        .send({ fee: { paymentMethod: paymentMethod2 } })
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
    const { wallet: refunderWallet, secretKey: refunderSecret } = await createAccount(pxe1)
    const refunder = refunderWallet

    //mint some tokens to the refunder
    const mintToRefunderTx = await token
      .withWallet(tokenOwner)
      .methods.mint_to_private(tokenOwner.getAddress(), refunder.getAddress(), mintAmount)
      .send({ fee: { paymentMethod: paymentMethod1 } })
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
      .send({ fee: { paymentMethod: paymentMethod1 } })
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
      .send({ fee: { paymentMethod: paymentMethod1 } })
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
        .send({ fee: { paymentMethod: paymentMethod2 } })
        .wait(),
    ).rejects.toThrowError("No notes to claim for this email hash")
  })

  //need test with multipl accounts sending notes to same email.
  // it.skip("multiple notes to email and claim", async () => {
  //   //create a new email
  //   const email3 = "test3@test.com"
  //   const email3Bytes = stringToFixedByteArray(email3, 20)
  //   const email3Fields = bytesToFields(email3Bytes)
  //   const email3Hash = poseidon2Hash(email3Fields)

  //   const mintAmount = 1000000n
  //   //sender 2
  //   const { wallet: sender2Wallet, secretKey: sender2Secret } = await createAccount(pxe1)
  //   const sender2 = sender2Wallet

  //   console.log("checkpoint 1")

  //   //mint some tokens to the sender2
  //   const mintToSender2Tx = await token.withWallet(tokenOwner).methods.mint_to_private(tokenOwner.getAddress(), sender2.getAddress(), mintAmount).send({ fee: { paymentMethod: paymentMethod1 } }).wait();

  //   console.log("checkpoint 2")
  //   const depositAmount = 100n

  //   //create auth witness for the deposit
  //   const sender2Authwit = await sender2.createAuthWit({
  //     caller: sts_escrow.address,
  //     action: token.methods.transfer_in_private(sender2.getAddress(), sts_escrow.address, depositAmount, 0)
  //   })

  //   console.log("sender2Authwit")

  //   //deposit tokens
  //   const depositTx = await sts_escrow.withWallet(sender2).methods
  //     .deposit(depositAmount, email3Hash, token.address)
  //     .with({ authWitnesses: [sender2Authwit] })
  //     .send({ fee: { paymentMethod: paymentMethod1 } })
  //     .wait();

  //   console.log("sender 2 deposit tx")

  //   //sender 3
  //   const { wallet: sender3Wallet, secretKey: sender3Secret } = await createAccount(pxe1)
  //   const sender3 = sender3Wallet

  //   //mint some tokens to the sender3
  //   const mintToSender3Tx = await token.withWallet(tokenOwner).methods.mint_to_private(tokenOwner.getAddress(), sender3.getAddress(), mintAmount).send({ fee: { paymentMethod: paymentMethod1 } }).wait();

  //   //create auth witness for the deposit
  //   const sender3Authwit = await sender3.createAuthWit({
  //     caller: sts_escrow.address,
  //     action: token.methods.transfer_in_private(sender3.getAddress(), sts_escrow.address, depositAmount, 0n)
  //   })

  //   console.log("sender3Authwit")

  //   //deposit tokens
  //   const depositTx2 = await sts_escrow.withWallet(sender3).methods
  //     .deposit(depositAmount, email3Hash, token.address)
  //     .with({ authWitnesses: [sender3Authwit] })
  //     .send({ fee: { paymentMethod: paymentMethod1 } })
  //     .wait();

  //   console.log("sender 3 deposit tx")

  //   //receiver claims the deposit
  //   const claimTx = await sts_escrow.withWallet(receiver).methods.claim(email3Hash).send({ fee: { paymentMethod: paymentMethod2 } }).wait();
  //   console.log("claimTx", claimTx)

  //   //check the balance of the receiver
  //   const receiverBalance = await token.withWallet(receiver).methods.balance_of_private(receiver.getAddress()).simulate()
  //   console.log("receiverBalance", receiverBalance)
  //   expect(receiverBalance).toBe(BigInt(2) * depositAmount)

  // })

  //TODO: more tests with sending multiple notes to multiple emails and then claiming,
})
