import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { EmailRegistryContract, EscrowForSTSContractArtifact } from "../../src/artifacts/index.js"
import { AccountWalletWithSecretKey, AztecAddress, createLogger, createPXEClient, deriveKeys, Fr, PXE, SponsoredFeePaymentMethod } from "@aztec/aztec.js"
import { SANDBOX_URL } from "../constants.js"

import { PublicKeyRegistry, EmailRegistryService, stringToFixedByteArray, bytesToFields } from "../../src/email"
import { sendEmptyTxs } from "../../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { generateJwks, generateJwt, loadKeyPairs } from "../utils/jwt.js"
import path from "path"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { EscrowForSTSContract } from "../../src/artifacts"
import { createAccount, deployToken } from "../helper.js"
import { getSponsoredFeePaymentMethod } from "../../src/fee/index.js"
import { TokenContract } from "@aztec/noir-contracts.js/Token"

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

  beforeAll(async () => {
    pxe = await createPXEClient(SANDBOX_URL)
    // wallets = await getDeployedTestAccountsWallets(pxe)
    // user = wallets[0]


    //escrow owner
    const { wallet: newWallet, secretKey: newSecret } = await createAccount(pxe)
    const escrowOwner = newWallet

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

    await pxe.registerContract({ instance: await sts_escrow.instance, artifact: EscrowForSTSContractArtifact })
    await pxe.registerAccount( escrowSecret, escrowPartialAddress )

    //deploy the token
    const { contract: TokenContract, instance: tokenInstance, artifact: tokenArtifact } = await deployToken(tokenOwner, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe)
    token = TokenContract
  })

  it("should deploy the contract and token", async () => {
    expect(sts_escrow.address).toBeDefined()
    expect(token.address).toBeDefined()
  })

  it("should mint some token goodies to the sender", async () => {

    mint_amount = 1000000n
    const mintToSenderTx = await token.withWallet(tokenOwner).methods.mint_to_private(tokenOwner.getAddress(), sender.getAddress(), mint_amount).send({ fee: { paymentMethod } }).wait();
    
    //check the balance of the sender
    const senderBalance = await token.withWallet(tokenOwner).methods.balance_of_private(sender.getAddress()).simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount)
  })

  it("sender can deposit to the escrow", async () => {

    const email = "test@test.com"

    const emailBytes = stringToFixedByteArray(email, 20)
    const emailFields = bytesToFields(emailBytes)
    emailHash = poseidon2Hash(emailFields)

    depositAmount = 100n

    //will need an authwit for this action
    //authwit for the deposit contract to get the deposit from the sender

    const senderAuthwit = await sender.createAuthWit({
      caller: sts_escrow.address,
      action: token.methods.transfer_in_private(sender.getAddress(), sts_escrow.address, depositAmount, 0)
    })

    const depositTx = await sts_escrow.withWallet(sender).methods.deposit(depositAmount, emailHash, token.address).with({ authWitnesses: [senderAuthwit] }).send({ fee: { paymentMethod } }).wait();
    console.log("depositTx", depositTx)

    //check the balance of the sender
    const senderBalance = await token.withWallet(sender).methods.balance_of_private(sender.getAddress()).simulate()
    console.log("senderBalance", senderBalance)
    expect(senderBalance).toBe(mint_amount - depositAmount)

  })

  it("receiver can claim the deposit", async () => {

    //the receiver will claim the deposit
    const claimTx = await sts_escrow.withWallet(receiver).methods.claim(emailHash).send({ fee: { paymentMethod } }).wait();
    console.log("claimTx", claimTx)

    //check the balance of the receiver
    const receiverBalance = await token.withWallet(receiver).methods.balance_of_private(receiver.getAddress()).simulate()
    console.log("receiverBalance", receiverBalance)
    expect(receiverBalance).toBe(depositAmount)
    
    
  })
})