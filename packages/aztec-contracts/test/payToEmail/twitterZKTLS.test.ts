import { beforeAll, it, describe, expect, afterAll } from "vitest"
import { AttestationFile, ParsedHashingData, parseHashingData } from "../../src/twitter/att_verifier_parsing/src";
import { setupAdditionalPXE, setupTest } from "../utils";
import { AccountWithSecretKey } from "@aztec/aztec.js/account";
import { bytesToFields, ContractName, ContractService, DEFAULT_CONTRACTS, ObsidionWalletTest, ProvenTx, stringToFixedByteArray, TokenService, Visibility } from "../../src";
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee";
import { Contract, ContractBase, ContractInstanceWithAddress, getContractInstanceFromInstantiationParams } from "@aztec/aztec.js/contracts";
import { TwitterTLSContract } from "../../src/artifacts/TwitterTLS";
import { attestation2, attestation3 } from "./twitterTLSFixture";
import { ConstructorParams } from "../../src/services/PTENoDeploy";
import { AztecAddress } from "@aztec/aztec.js/addresses";
import { Fr } from "@aztec/aztec.js/fields";
import { PaylinkInitParams } from "../../src/services/PaylinkService";
import { Asset } from "./ZKPEscrow.test";
import { MessageContext } from "@aztec/stdlib/logs";
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi";
import { deriveKeys } from "@aztec/stdlib/keys";
import { GasSettings } from "@aztec/stdlib/gas";
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account";
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants";
import { TxHash } from "@aztec/stdlib/tx";
import { keccak_256 } from "@noble/hashes/sha3";
import { sha256 } from "@noble/hashes/sha2";
import { Field } from "../../../mobile/aztec/simulator/dest/public/avm/avm_memory_types";
import { poseidon2 } from "@zkpassport/utils";
import { AztecNode } from "@aztec/aztec.js/node";


const MAX_RESPONSE_NUM = 1;
const ALLOWED_URL = ["https://api.x.com"]
const GRUMPKIN_BATCH_SIZE = 253;
const MAX_URL_LEN = 1024;

const DEFAULT_ACCOUNT_INDEX = 0
const SENDER_ACCOUNT_INDEX = 1
const RECEIVER_ACCOUNT_INDEX = 2

const tokenType = "USDC"
const asset: Asset = {
  name: "USDC",
  symbol: "USDC",
  address: "",
  decimals: 9,
  tokenType: tokenType,
}


describe("Twitter ZK TLS", () => {
  let wallet: ObsidionWalletTest
  let deployerAccount: AccountWithSecretKey
  let senderAccount: AccountWithSecretKey
  let recipientAccount: AccountWithSecretKey
  let contractService: ContractService
  let paymentMethod: SponsoredFeePaymentMethod
  let twitterTLSContract: ContractBase
  let attestationData: ParsedHashingData
  let instance: ContractInstanceWithAddress
  let secret: Fr
  let token: AztecAddress
  let tokenService: TokenService
  let mint_amount: number
  let classID: Fr
  let initHash: Fr
  let ciphertext: FieldLike[]
  let messageContext: MessageContext
  let twitterZKTLS: ContractInstanceWithAddress
  let twitterZKTLSAddress: AztecAddress
  let twitterZKTLSContract: TwitterTLSContract
  let artifact: ContractArtifact
  let txHash: TxHash
  let userHash: Fr
  let node: AztecNode
  let receiverWallet: ObsidionWalletTest
  let receiverAccount: AccountWithSecretKey
  let receiverTokenService: TokenService
  let attestationData2: ParsedHashingData

  beforeAll(async () => {
    const { wallet: _wallet, accounts: _accounts, contractService: _contractService, sponsoredFeePaymentMethod: _paymentMethod } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[0]
    senderAccount = _accounts[1]
    recipientAccount = _accounts[2]
    contractService = _contractService
    paymentMethod = _paymentMethod
    node = _wallet.node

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

    await mint.txPromise

  })

  it("should verify the attestation", () => {

    const attestationDataa: AttestationFile = JSON.parse(JSON.stringify(attestation2));

    attestationData = parseHashingData(attestationDataa, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URL,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    });

    const attestationDataa2: AttestationFile = JSON.parse(JSON.stringify(attestation3));

    // this is the incorrect attestation data, that should fail
    attestationData2 = parseHashingData(attestationDataa2, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URL,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    });

    // console.log(attestationData);
  })

  it("should recreate the attestation hash of the username", async () => {
    // ok, need to get the hash of the username from the attestation data
    const some = attestationData.dataHashes

    const name = "\"niallinio\"";
    const nameBytes = Buffer.from(name, "utf8")
    const nameHash = sha256(nameBytes)
    userHash = Fr.fromBuffer(Buffer.from(nameHash))

    console.log("some: ", some[0].toString())
    console.log("userHash: ", userHash.toString())

    expect(some[0].toString()).toBe(nameHash.toString())

    // const urlLen = ALLOWED_URL[0].length
    // console.log("urlLen: ", urlLen)
    const urlBytes = stringToFixedByteArray(ALLOWED_URL[0], MAX_URL_LEN)
    const urlFields = bytesToFields(urlBytes)
    const allowedUrlHash = '0x' + (await poseidon2(urlFields)).toString(16)

    console.log("allowedUrlHash: ", allowedUrlHash)


  })

  it("should deploy the contract", async () => {

    artifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.twitterTLS as ContractName,
    )

    const sendAmount = 1000n

    const from_claimable = Math.floor(Date.now() / 1000)
    const until_claimable = Math.floor(Date.now() / 1000) + 90 // 90 seconds

    // TODO: Include hash of the screenName, this will be SHA?

    const constructorParams: PaylinkInitParams = {
      amount: sendAmount,
      hash: userHash,
      token: token,
      from_claimable: BigInt(from_claimable),
      until_claimable: BigInt(until_claimable),
    }

    secret = Fr.random()
    instance = await getContractInstanceFromInstantiationParams(
      artifact,
      {
        constructorArgs: [constructorParams.amount, constructorParams.hash, constructorParams.token, constructorParams.from_claimable, constructorParams.until_claimable],
        salt: new Fr(0n),
        publicKeys: (await deriveKeys(secret)).publicKeys,
      }
    )

    classID = instance.currentContractClassId
    initHash = instance.initializationHash

    twitterZKTLS = await wallet.registerContract(instance, artifact, secret)
    twitterZKTLSAddress = twitterZKTLS.address

    const authwit = await tokenService.constructTransferCallAuthwit(
      asset,
      sendAmount,
      senderAccount.getAddress(),
      twitterZKTLSAddress,
    )

    twitterZKTLSContract = TwitterTLSContract.at(twitterZKTLSAddress, artifact, wallet)

    const interaction = twitterZKTLSContract.methods.constructor(constructorParams.amount, constructorParams.hash, constructorParams.token, constructorParams.from_claimable, constructorParams.until_claimable)

    const executionPayload = await interaction.request({ authWitnesses: [authwit] })

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await wallet.node.getCurrentBaseFees()
    });

    const txRequest = await senderAccount.createTxExecutionRequest(
      executionPayload,
      gasSettings,
      {
        txNonce: Fr.random(),
        cancellable: false,
        feePaymentMethodOptions: AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE,
      },
    )

    const txProvingResult = await wallet.pxe.proveTx(txRequest);
    const provenTx = new ProvenTx(
      wallet.node,
      await txProvingResult.toTx(),
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
    );

    const offchainEffects = provenTx.offchainEffects


    if (offchainEffects.length === 0) {
      throw new Error("No offchain effects found")
    }

    const firstEffect = offchainEffects[0]!
    ciphertext = firstEffect.data.slice(2, PRIVATE_LOG_CIPHERTEXT_LEN)

    const sentTx = provenTx.send()
    const tx = await sentTx.wait()


    txHash = await sentTx.getTxHash()

    const balanceAfter = await tokenService.getPrivateBalance(token, senderAccount.getAddress())
    console.log("balanceAfter: ", balanceAfter)
    expect(balanceAfter).toBeLessThan(mint_amount)

    expect(tx).toBeDefined()

  })

  it("should verify the attestation", async () => {

    const directory = 'pxe-two'
    const receiverSetup = await setupAdditionalPXE(node, true, directory)
    receiverWallet = receiverSetup.wallet
    receiverAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]

    receiverTokenService = await TokenService.create(receiverWallet, receiverAccount)
    const tokenArtifact = await tokenService['contractService'].getArtifactForContract('USDC');
    const tokenInstance = await node.getContract(token);

    if (tokenInstance) {
      await receiverWallet.pxe.registerContract({
        instance: tokenInstance,
        artifact: tokenArtifact
      });
    }

    // register the ptx contract
    await receiverWallet.registerContract(instance, artifact, secret)

    const txEffectData = (await wallet.node.getTxEffect(txHash))!.data

    // for this the user just needs the address and the txHash
    messageContext = MessageContext.fromTxEffectAndRecipient(txEffectData, twitterZKTLSAddress)

    await twitterZKTLSContract.methods.process_message(ciphertext, messageContext.toNoirStruct()).simulate({ from: recipientAccount.getAddress() })

    // should fail with the incorrect attestation data
    const interaction2 = twitterZKTLSContract.methods.claim(
      attestationData2.publicKeyX,
      attestationData2.publicKeyY,
      attestationData2.hash,
      attestationData2.signature,
      attestationData2.requestUrls[0],
      attestationData2.allowedUrls[0],
      attestationData2.dataHashes[0],
      attestationData2.plainJsonResponses[0],
      attestationData2.id,
      token, // PLACEHOLDER
    )

    await expect(interaction2.simulate({ from: recipientAccount.getAddress() })).rejects.toThrow("Incorrect ID to Claim Payment")

    const interaction = twitterZKTLSContract.methods.claim(
      attestationData.publicKeyX,
      attestationData.publicKeyY,
      attestationData.hash,
      attestationData.signature,
      attestationData.requestUrls[0],
      attestationData.allowedUrls[0],
      attestationData.dataHashes[0],
      attestationData.plainJsonResponses[0],
      attestationData.id,
      token, // PLACEHOLDER
    )

    const sim = await interaction.simulate({ from: recipientAccount.getAddress() })
    console.log("sim: ", sim)

    const profileResult = await interaction.profile({
      from: senderAccount.getAddress(),
      profileMode: "gates",
      skipProofGeneration: true,
    })

    const executionNames = (await interaction.request()).calls.map((call) => call.name)
    console.log("Profile results:", profileResult.executionSteps, executionNames)

    const result = await interaction.send({ from: recipientAccount.getAddress() }).wait()
    console.log("result: ", result)
    expect(result).toBeDefined()
  })
})
