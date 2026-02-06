import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractName, ContractService, DEFAULT_CONTRACTS, EmailRegistryContract, MethodOptions, sendEmptyTxs, TokenService, Visibility } from "../../src"
import {
  setupTest,
  restoreFetch,
  generateJwt,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  createJwtPayload,
  createSecondJwtPayload,
  setupJwtMocking,
  shouldProfile,
} from "../utils"
import { bytesToFields, EMAIL_LEN, prepareJwtFromGoogle, PublicKeyRegistry, stringToFixedByteArray } from "../../src/email"
import { EmailRegistryService } from "../../src/services/EmailRegistryService"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { PayToEmailService } from "../../src/services/PayToEmailService"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { Asset } from "./payToEmail.test"
import { deriveKeys } from "@aztec/stdlib/keys"
import { Fr } from "@aztec/aztec.js/fields"
import { PayToEmailContract } from "../../src/artifacts/PayToEmail"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { ContractInstanceWithAddress, DeployOptions } from "@aztec/aztec.js/contracts"
import { profile } from "../utils/profiler"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { encodeJwtInput } from "../../src/email/utils"



// The idea for this test is that we will deploy the singleton contract
// and ssee if another pxe can get access to the other notes in the contract if it has it registered


const PAY_TO_EMAIL_ID_DOMAIN_SEPARATOR = 0x54524550

describe("Pay to Email", () => {
  let wallet: ObsidionWalletTest
  let emailRegistryContract: EmailRegistryContract
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt1: any
  let processedJwt2: any
  let preEmailHash1: bigint
  let subHash1: bigint
  let token: AztecAddress
  let mint_amount: number
  let recipientAccount: AccountWithSecretKey
  let tokenService: TokenService
  let senderAccount: AccountWithSecretKey
  let deployerAccount: AccountWithSecretKey
  let paytoEmailAddress: AztecAddress
  let paytoEmailService: PayToEmailService
  let payToEmailSecret: string
  let payToEmailPartialAddress: string
  let payToEmailSender: string
  let payToEmailToken: string
  let payToEmailSecret2: string
  let payToEmailPartialAddress2: string
  let networkID: bigint
  let contractService: ContractService
  let paytoEmailContract: PayToEmailContract
  let paymentMethod: SponsoredFeePaymentMethod
  let paytoEmailContractInstance: ContractInstanceWithAddress
  let depositID: Fr

  // The token has 9 decimals, so we need a small human-readable amount
  const sendAmount = "10" // Will be converted to full units by the service based on 9 decimals

  const tokenType = "USDC"

  let asset: Asset = {
    name: "USDC",
    symbol: "USDC",
    address: "",
    decimals: 9,
    tokenType: tokenType,
  }

  beforeAll(async () => {
    // Setup JWT mocking
    const jwtPayload = createJwtPayload()
    const jwtPayload2 = createSecondJwtPayload(jwtPayload)
    const { jwt: generatedJwt, keyPairs } = setupJwtMocking(jwtPayload)
    jwt = generatedJwt
    // Generate second JWT with different email for wrong-person test
    jwt2 = generateJwt(jwtPayload2, keyPairs[0])

    const { wallet: _wallet, accounts: _accounts, contractService: _contractService, sponsoredFeePaymentMethod: _sponsoredFeePaymentMethod } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]
    contractService = _contractService
    paymentMethod = _sponsoredFeePaymentMethod


    tokenService = await TokenService.create(wallet, senderAccount)

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: senderAccount.getAddress(),
      deployerAccount: senderAccount,
    })
    token = tokenContract.address

    console.log("token deployed paytoemail", token.toString())

    asset.address = token.toString()

    // Mint enough tokens for the test
    // We're using raw amount directly with useRawAmount=true
    mint_amount = Number(1000000000000000000)

    const mint = await tokenService.mintToken(
      tokenContract.address,
      senderAccount.getAddress(),
      mint_amount.toString(),
      Visibility.PRIVATE,
      { userAccount: senderAccount, useRawAmount: true },
    )

    // await mint.txPromise

    networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )

    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    // // Update Google public keys using the service
    await emailRegistryService.addAudToContract()

    // // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    processedJwt1 = processedJwt.input
    preEmailHash1 = processedJwt.emailHash
    subHash1 = processedJwt.subHash

    // // Process second JWT for wrong-person test
    const processedJwtWrong = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    processedJwt2 = processedJwtWrong.input

    // const block1 = await wallet.node.getBlockNumber()
    // console.log("block1", block1)

    // // Explicitly register JWT ID with contract to ensure it's available
    // await sendEmptyTxs(wallet, deployerAccount, 2)

    //check the balance of the sender
    // we have not made the service for this yet
    // paytoEmailService = new PayToEmailService(
    //   wallet,
    //   senderAccount,
    //   tokenService,
    //   emailRegistryAddress,
    // )
  })

  it ("should deploy the singleton contract", async () => {
    const secret = Fr.random()
    const pubkeys = (await deriveKeys(secret)).publicKeys

    const artifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.payToEmail,
    )

    const minClaimDelay = 1
    const maxClaimDelay = 100
    const minClaimWindow = 1
    const maxClaimWindow = 101

    const deployment = PayToEmailContract.deployWithPublicKeys(
      pubkeys,
      wallet,
      artifact,
      emailRegistryAddress,
      minClaimDelay,
      maxClaimDelay,
      minClaimWindow,
      maxClaimWindow,
    )

    const deployOptions: DeployOptions = {
      from: deployerAccount.getAddress(),
    }
    const instance = await deployment.getInstance(deployOptions)

    paytoEmailContractInstance = await wallet.registerContract(instance, artifact, secret);

    paytoEmailContract = await deployment.send(deployOptions).deployed()
    paytoEmailAddress = paytoEmailContract.address

    expect(paytoEmailAddress).toBeDefined()
  })

  it("should deposit to the contract", async () => {

    const amount = 1000n
    const email = "johnny@obsidion.xyz"
    const emailBytes = stringToFixedByteArray(email, EMAIL_LEN)
    const emailFields = bytesToFields(emailBytes)
    const emailHash = poseidon2Hash(emailFields)

    const from_claimable = Math.floor(Date.now() / 1000)
    const until_claimable = from_claimable + 100
    const randomness = Fr.random()

    // get the balance of the sender
    const senderBalanceBefore = await tokenService.getPrivateBalance(token, senderAccount.getAddress())

    //get the token contract
    const tokenArtifact = await contractService.getArtifactForContract(
      asset.symbol as ContractName,
    )

    const tokenInstance = await contractService.getContractWithArtifactAndAddress(
      AztecAddress.fromString(asset.address),
      wallet,
      tokenArtifact,
    )

    // generate the authwit
    const tokenTransferCall = tokenInstance.methods.transfer_private_to_private(
      senderAccount.getAddress(),
      paytoEmailAddress,
      amount,
      0,
    )

    const authwit = await wallet.createAuthWit(senderAccount.getAddress(), { caller: paytoEmailAddress, call: await tokenTransferCall.getFunctionCall() });

    const depositCall = paytoEmailContract.methods.deposit(
      token,
      amount,
      emailHash,
      from_claimable,
      until_claimable,
      randomness,
    )

    await profile(depositCall, { from: senderAccount.getAddress() , authWitnesses: [authwit] })

    const depositSend = depositCall.send({ from: senderAccount.getAddress() , authWitnesses: [authwit] })

    const deposit = await depositSend.wait()

    expect(deposit).toBeDefined()

    //expect the sender balance to decrease
    const senderBalanceAfter = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    expect(senderBalanceAfter).toBe(senderBalanceBefore - amount)

    // Hash the sender address to match contract logic
    const senderHash = poseidon2Hash([senderAccount.getAddress().toBigInt()])

    depositID = await poseidon2HashWithSeparator([
      emailHash,
      amount,
      token,
      senderHash,
      from_claimable,
      until_claimable,
      randomness,
    ], PAY_TO_EMAIL_ID_DOMAIN_SEPARATOR)
  })


  it("should claim the deposit", async () => {
    const claimCall = paytoEmailContract.methods.claim(
      depositID,
      encodeJwtInput(processedJwt1),
    )

    const claim = await claimCall.send({ from: recipientAccount.getAddress() }).wait()

    expect(claim).toBeDefined()

    //expect the sender balance to increase
    const recipientBalanceAfter = await tokenService.getPrivateBalance(token, recipientAccount.getAddress())
    expect(recipientBalanceAfter).toBeGreaterThan(0)
  })

  it(" should try to claim again and fail ", async () => {
    const claimCall = paytoEmailContract.methods.claim(
      depositID,
      encodeJwtInput(processedJwt1),
    )

  expect( await claimCall.send({ from: recipientAccount.getAddress() }).wait()).toThrow()
  })

  // then we make another escrow

  // then we try to get notes from another pxe, see if it can see the other note, with get notes

  // then we can try the approach where only the nullifier key is shared, and somehow we insert the note into the pxe.
})
