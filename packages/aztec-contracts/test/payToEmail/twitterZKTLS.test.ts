import { beforeAll, it, describe, expect, afterAll } from "vitest"
import {
  AttestationFile,
  ParsedHashingData,
  parseHashingData,
} from "../../src/twitter/att_verifier_parsing/src"
import { setupAdditionalPXE, setupTest } from "../utils"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import {
  bytesToFields,
  ContractName,
  ContractService,
  DEFAULT_CONTRACTS,
  ObsidionWalletTest,
  ProvenTx,
  stringToFixedByteArray,
  TokenService,
  Visibility,
} from "../../src"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  Contract,
  ContractBase,
  ContractInstanceWithAddress,
  getContractInstanceFromInstantiationParams,
} from "@aztec/aztec.js/contracts"
import { TwitterTLSContract } from "../../src/artifacts/TwitterTLS"
import { attestation2, attestation3 } from "./twitterTLSFixture"
import { ConstructorParams } from "../../src/services/PTENoDeploy"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { PaylinkInitParams } from "../../src/services/PaylinkService"
import { Asset } from "./ZKPEscrow.test"
import { MessageContext } from "@aztec/stdlib/logs"
import { ContractArtifact, FieldLike } from "@aztec/aztec.js/abi"
import { deriveKeys } from "@aztec/stdlib/keys"
import { GasSettings } from "@aztec/stdlib/gas"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec/constants"
import { TxHash } from "@aztec/stdlib/tx"
import { keccak_256 } from "@noble/hashes/sha3"
import { sha256 } from "@noble/hashes/sha2"
import { Field } from "../../../mobile/aztec/simulator/dest/public/avm/avm_memory_types"
import { poseidon2 } from "@zkpassport/utils"
import { AztecNode } from "@aztec/aztec.js/node"

import { deriveMasterNullifierSecretKey, computeAppNullifierSecretKey } from "@aztec/stdlib/keys"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { GeneratorIndex } from "@aztec/constants"
import { siloNullifier } from "@aztec/stdlib/hash"
import { MerkleTreeId } from "@aztec/stdlib/trees"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"

const MAX_RESPONSE_NUM = 1
const ALLOWED_URL = ["https://api.x.com"]
const GRUMPKIN_BATCH_SIZE = 253
const MAX_URL_LEN = 1024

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
  let potentialNoteHashes: Fr[]
  let claimTxHash: TxHash

  beforeAll(async () => {
    const {
      wallet: _wallet,
      accounts: _accounts,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _paymentMethod,
    } = await setupTest()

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
    const attestationDataa: AttestationFile = JSON.parse(JSON.stringify(attestation2))

    attestationData = parseHashingData(attestationDataa, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URL,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    })

    const attestationDataa2: AttestationFile = JSON.parse(JSON.stringify(attestation3))

    // this is the incorrect attestation data, that should fail
    attestationData2 = parseHashingData(attestationDataa2, {
      maxResponseNum: MAX_RESPONSE_NUM,
      allowedUrls: ALLOWED_URL,
      grumpkinBatchSize: GRUMPKIN_BATCH_SIZE,
    })

    // console.log(attestationData);
  })

  it("should recreate the attestation hash of the username", async () => {
    // ok, need to get the hash of the username from the attestation data
    const some = attestationData.dataHashes

    const name = '"niallinio"'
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
    const allowedUrlHash = "0x" + (await poseidon2(urlFields)).toString(16)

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
    instance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        constructorParams.amount,
        constructorParams.hash,
        constructorParams.token,
        constructorParams.from_claimable,
        constructorParams.until_claimable,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(secret)).publicKeys,
    })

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

    const interaction = twitterZKTLSContract.methods.constructor(
      constructorParams.amount,
      constructorParams.hash,
      constructorParams.token,
      constructorParams.from_claimable,
      constructorParams.until_claimable,
    )

    const executionPayload = await interaction.request({ authWitnesses: [authwit] })

    const gasSettings = GasSettings.default({
      maxFeesPerGas: await wallet.node.getCurrentBaseFees(),
    })

    const txRequest = await senderAccount.createTxExecutionRequest(executionPayload, gasSettings, {
      txNonce: Fr.random(),
      cancellable: false,
      feePaymentMethodOptions: AccountFeePaymentMethodOptions.PREEXISTING_FEE_JUICE,
    })

    const txProvingResult = await wallet.pxe.proveTx(txRequest)
    const provenTx = new ProvenTx(
      wallet.node,
      await txProvingResult.toTx(),
      txProvingResult.getOffchainEffects(),
      txProvingResult.stats,
    )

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

  // check the claim
  it("should check the claim status", async () => {
    const claimStatus = await isPaylinkClaimed(twitterZKTLSAddress, secret, txHash, wallet.node)
    console.log("claimStatus: ", claimStatus)
    expect(claimStatus).toBe(false)
  })

  it("should verify the attestation", async () => {
    const directory = "pxe-two"
    const receiverSetup = await setupAdditionalPXE(node, true, directory)
    receiverWallet = receiverSetup.wallet
    receiverAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]

    receiverTokenService = await TokenService.create(receiverWallet, receiverAccount)
    const tokenArtifact = await tokenService["contractService"].getArtifactForContract("USDC")
    const tokenInstance = await node.getContract(token)

    if (tokenInstance) {
      await receiverWallet.pxe.registerContract({
        instance: tokenInstance,
        artifact: tokenArtifact,
      })
    }

    // register the ptx contract
    await receiverWallet.registerContract(instance, artifact, secret)

    const txEffectData = (await wallet.node.getTxEffect(txHash))!.data

    potentialNoteHashes = txEffectData.noteHashes

    console.log("txEffectData: ", txEffectData) // perhaps all this data can be reconstructed from what we have. Seems just like normal metadata.
    // console.log("offchainEffects: ", txEffectData.offchainEffects)
    console.log(
      "noteHashes from constructor: ",
      txEffectData.noteHashes.map((h) => h.toString()),
    )

    // for this the user just needs the address and the txHash
    messageContext = MessageContext.fromTxEffectAndRecipient(txEffectData, twitterZKTLSAddress)

    // this is the structure of this

    // `public txHash: TxHash,
    // public uniqueNoteHashesInTx: Fr[],
    // public firstNullifierInTx: Fr,
    // public recipient: AztecAddress,`

    // this is all that we need
    // return new MessageContext(txEffect.txHash, txEffect.noteHashes, txEffect.nullifiers[0], recipient);
    // recipient is known
    // maybe we can include the noteHashes and nullifier?

    // all this does is prevents the user from calling the node.

    await twitterZKTLSContract.methods
      .process_message(ciphertext, messageContext.toNoirStruct())
      .simulate({ from: recipientAccount.getAddress() })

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

    await expect(interaction2.simulate({ from: recipientAccount.getAddress() })).rejects.toThrow(
      "Incorrect ID to Claim Payment",
    )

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

    // Store claim tx hash for later verification
    claimTxHash = result.txHash

    // Check what nullifiers were created in the claim transaction
    const claimTxEffect = (await wallet.node.getTxEffect(result.txHash))!.data
    console.log(
      "Nullifiers from claim tx: ",
      claimTxEffect.nullifiers.map((n) => n.toString()),
    )
    console.log(
      "Note hashes from claim tx: ",
      claimTxEffect.noteHashes.map((h) => h.toString()),
    )

    expect(result).toBeDefined()
  })

  it("should derives the nullifier for the Paylink note", async () => {
    console.log("\n=== Testing nullifier derivation with different keys ===")
    console.log("Constructor transaction note hashes to check:")
    potentialNoteHashes.forEach((h, i) => console.log(`  [${i}] ${h.toString()}`))

    // First, let's identify what each note hash is by looking at the constructor tx details
    const constructorTxEffect = (await wallet.node.getTxEffect(txHash))!.data
    console.log("\n=== Constructor Transaction Analysis ===")
    console.log("Transaction Hash:", txHash.toString())
    console.log(
      "Nullifiers in constructor (notes consumed):",
      constructorTxEffect.nullifiers.length,
    )
    console.log("  [0] is the tx nullifier (first nullifier is always tx hash)")
    constructorTxEffect.nullifiers
      .slice(0, 5)
      .forEach((n, i) => console.log(`  Nullifier [${i}]: ${n.toString()}`))
    console.log(
      "\nNote hashes in constructor (notes created):",
      constructorTxEffect.noteHashes.length,
    )
    console.log("  One of these should be the PaylinkNote delivered as UNCONSTRAINED_OFFCHAIN")
    console.log("  The others are token notes from the transfer_private_to_private call")

    // Get the account secrets from the initial test data
    const accountsData = await getInitialTestAccountsData()
    const senderSecret = accountsData[SENDER_ACCOUNT_INDEX].secret
    const recipientSecret = accountsData[RECEIVER_ACCOUNT_INDEX].secret

    // Derive keys for all three accounts
    const contractMasterNullifierKey = deriveMasterNullifierSecretKey(secret)
    const contractNhkApp = await computeAppNullifierSecretKey(
      contractMasterNullifierKey,
      twitterZKTLSAddress,
    )

    const senderMasterNullifierKey = deriveMasterNullifierSecretKey(senderSecret)
    const senderNhkApp = await computeAppNullifierSecretKey(
      senderMasterNullifierKey,
      twitterZKTLSAddress,
    )

    const recipientMasterNullifierKey = deriveMasterNullifierSecretKey(recipientSecret)
    const recipientNhkApp = await computeAppNullifierSecretKey(
      recipientMasterNullifierKey,
      twitterZKTLSAddress,
    )

    console.log("\nDerived nullifier keys:")
    console.log("  Contract app nullifier key:", contractNhkApp.toString())
    console.log("  Sender app nullifier key:  ", senderNhkApp.toString())
    console.log("  Recipient app nullifier key:", recipientNhkApp.toString())
    console.log("\nToken contract address:", token.toString())
    console.log("TwitterTLS contract address:", twitterZKTLSAddress.toString())

    for (let i = 0; i < potentialNoteHashes.length; i++) {
      const noteHash = potentialNoteHashes[i]
      console.log(`\n=== Note Hash [${i}]: ${noteHash.toString()} ===`)

      // Try with each key and contract combination
      const scenarios = [
        {
          name: "Contract (TwitterTLS)",
          nhkApp: contractNhkApp,
          contractAddress: twitterZKTLSAddress,
        },
        { name: "Sender (TwitterTLS)", nhkApp: senderNhkApp, contractAddress: twitterZKTLSAddress },
        {
          name: "Recipient (TwitterTLS)",
          nhkApp: recipientNhkApp,
          contractAddress: twitterZKTLSAddress,
        },
        { name: "Contract (Token)", nhkApp: contractNhkApp, contractAddress: token },
        { name: "Sender (Token)", nhkApp: senderNhkApp, contractAddress: token },
        { name: "Recipient (Token)", nhkApp: recipientNhkApp, contractAddress: token },
      ]

      for (const { name, nhkApp, contractAddress } of scenarios) {
        const innerNullifier = await poseidon2HashWithSeparator(
          [noteHash, nhkApp],
          GeneratorIndex.NOTE_NULLIFIER,
        )

        const siloedNullifier = await siloNullifier(contractAddress, innerNullifier)

        const [leafIndex] = await wallet.node.findLeavesIndexes(
          "latest",
          MerkleTreeId.NULLIFIER_TREE,
          [siloedNullifier],
        )

        const isNullified = leafIndex?.data !== undefined
        const status = isNullified ? "✓ NULLIFIED" : "✗ active"

        console.log(
          `  ${name.padEnd(25)} nullifier: ${siloedNullifier
            .toString()
            .substring(0, 20)}... ${status}`,
        )

        if (isNullified) {
          console.log(`    *** MATCH FOUND! This note was nullified using ${name} ***`)
          console.log(`    Full nullifier: ${siloedNullifier.toString()}`)
          console.log(`    Tree index: ${leafIndex.data}`)
        }
      }
    }
  })

  it("should show what got nullified in claim vs constructor", async () => {
    console.log("\n=== Analyzing Token Note Nullification ===")
    console.log("Constructor note hashes [1] and [2] should be nullified in claim")
    console.log("But they're showing as 'active'. Let's investigate why...\n")

    // Get both transaction effects
    const constructorTx = (await wallet.node.getTxEffect(txHash))!.data

    console.log("Constructor transaction:")
    console.log("  Note hashes created:", constructorTx.noteHashes.length)
    console.log("  Nullifiers emitted:", constructorTx.nullifiers.length)

    console.log("\nChecking recent blocks for claim transaction...")
    const tips = await wallet.node.getL2Tips()
    const latestBlockNum = tips.latest.number

    // Check last few blocks
    for (
      let blockNum = latestBlockNum;
      blockNum > latestBlockNum - 5 && blockNum >= 0;
      blockNum--
    ) {
      const block = await wallet.node.getBlock(blockNum)
      if (block && block.body.txEffects.length > 0) {
        console.log(`\nBlock ${blockNum}: ${block.body.txEffects.length} transactions`)
        block.body.txEffects.forEach((txEffect, txIdx) => {
          if (txEffect.nullifiers.length > 1) {
            // Skip empty txs
            console.log(
              `  Tx ${txIdx}: ${txEffect.nullifiers.length} nullifiers, ${txEffect.noteHashes.length} note hashes`,
            )
          }
        })
      }
    }
  })

  it("should prove the derived nullifier matches the claim transaction", async () => {
    console.log("\n=== DEFINITIVE PROOF: Derived vs Actual Nullifier ===")

    // 1. Derive the PaylinkNote nullifier using our method
    const contractMasterNullifierKey = deriveMasterNullifierSecretKey(secret)
    const contractNhkApp = await computeAppNullifierSecretKey(
      contractMasterNullifierKey,
      twitterZKTLSAddress,
    )

    const paylinkNoteHash = potentialNoteHashes[0] // We know this is the PaylinkNote
    const innerNullifier = await poseidon2HashWithSeparator(
      [paylinkNoteHash, contractNhkApp],
      GeneratorIndex.NOTE_NULLIFIER,
    )
    const derivedNullifier = await siloNullifier(twitterZKTLSAddress, innerNullifier)

    console.log("Derived PaylinkNote nullifier:")
    console.log("  ", derivedNullifier.toString())

    // 2. Get the actual nullifiers from the claim transaction
    const claimTxEffect = (await wallet.node.getTxEffect(claimTxHash))!.data
    console.log("\nActual nullifiers emitted in claim transaction:")
    claimTxEffect.nullifiers.forEach((n, i) => {
      console.log(`  [${i}] ${n.toString()}`)
    })

    // 3. Check if our derived nullifier matches any of the claim transaction nullifiers
    const matchIndex = claimTxEffect.nullifiers.findIndex((n) => n.equals(derivedNullifier))

    console.log("\n=== RESULT ===")
    if (matchIndex >= 0) {
      console.log(`MATCH FOUND at index [${matchIndex}]!`)
      console.log("Our derived nullifier EXACTLY matches a nullifier in the claim transaction!")
    } else {
      console.log(" NO MATCH - This shouldn't happen if our analysis is correct")
      console.log("Derived nullifier not found in claim transaction nullifiers")
    }

    // Assert the match
    expect(matchIndex).toBeGreaterThanOrEqual(0)
    expect(claimTxEffect.nullifiers[matchIndex].equals(derivedNullifier)).toBe(true)
  })

  // check the claim status again
  it("should check the claim status again", async () => {
    const claimStatus = await isPaylinkClaimed(twitterZKTLSAddress, secret, txHash, wallet.node)
    console.log("claimStatus: ", claimStatus)
    expect(claimStatus).toBe(true)
  })
})

// // Given: contract address, contract secret, constructor txHash
async function isPaylinkClaimed(
  contractAddress: AztecAddress,
  contractSecret: Fr,
  constructorTxHash: TxHash,
  node: AztecNode,
): Promise<boolean> {
  // 1. Get note hash [0] from constructor transaction
  const txEffect = await node.getTxEffect(constructorTxHash)
  const paylinkNoteHash = txEffect?.data.noteHashes[0] // First note hash is PaylinkNote!

  // 2. Derive nullifier using contract's keys
  const masterNullifierKey = deriveMasterNullifierSecretKey(contractSecret)
  const nhkApp = await computeAppNullifierSecretKey(masterNullifierKey, contractAddress)
  const innerNullifier = await poseidon2HashWithSeparator(
    [paylinkNoteHash!, nhkApp],
    GeneratorIndex.NOTE_NULLIFIER,
  )
  const siloedNullifier = await siloNullifier(contractAddress, innerNullifier)

  // 3. Check if nullifier exists in the tree
  const [leafIndex] = await node.findLeavesIndexes("latest", MerkleTreeId.NULLIFIER_TREE, [
    siloedNullifier,
  ])

  return leafIndex?.data !== undefined // true = claimed, false = available
}
