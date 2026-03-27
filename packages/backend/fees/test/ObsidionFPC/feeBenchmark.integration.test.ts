/**
 * Fee Estimation Benchmark
 *
 * Runs all three FPC scenarios (sponsor, sponsor_zk, quote) with multiple inner
 * functions and outputs a comparison table showing simulated estimate vs actual
 * transactionFee.
 *
 * Two-pass estimation: first simulate without FPC to get base gas, then simulate
 * again with the FPC payment method to get accurate teardown gas.
 *
 * Requires a running Aztec sandbox (`aztec start --sandbox`) + Anvil (`anvil`).
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  L1_CHAIN_ID,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  QuoteFPCFeePaymentMethod,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Contract, ContractFunctionInteraction, SendInteractionOptions, SimulationResult } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { Fr } from "@aztec/aztec.js/fields"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { mnemonicToAccount } from "viem/accounts"
import { createPublicClient, createWalletClient, http } from "viem"
import { foundry } from "viem/chains"
import { createLogger } from "@aztec/foundation/log"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createHash } from "crypto"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { p256 } from "@noble/curves/p256"
import { GasSettings } from "@aztec/stdlib/gas"
import { deriveKeys } from "@aztec/stdlib/keys"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import dotenv from "dotenv"

import { inspectTransaction } from "../utils.js"
import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ObsidionFPCContract } from "../../../../aztec-contracts/src/artifacts/ObsidionFPC.js"
import { ZKAppAttestFeePaymentMethod } from "../../../../aztec-contracts/src/feePaymentMethod/zk_app_attest_fee_payment_method.js"
import { sendEmptyTxs } from "../../../../aztec-contracts/src/utils/helper.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { EnrollmentPortalClient } from "../../src/appAttest/enrollmentPortalClient.js"
import { BenchmarkFeePaymentMethod } from "../../../../aztec-contracts/src/feePaymentMethod/benchmark_fee_payment_method.js"
import { MergeFPCService, MergeSigner } from "../../src/ObsidionFPC/index.js"
import { getUtcDateInt } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js"

dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const SPONSOR_GAS_BUFFER_PERCENT = 10000
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const INITIAL_TOKEN_BALANCE = 100000000000000000000000000000n
const TRANSFER_AMOUNT = 10000n
const KEY_DERIVATION_DOMAIN_SEP = 0x41505041 // "APPA"
const SPONSOR_ZK_SELECTOR = 0x3c8872e1

const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

const ANVIL_ACCOUNT = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "..", "l1-bridge")

// Paths to fixture proof/vkey
const PROOF_DIR = join(
  __dirname,
  "../../../../aztec-contracts/contracts/circuits/app_attest_key_derivation/target/proof",
)
const VK_DIR = join(
  __dirname,
  "../../../../aztec-contracts/contracts/circuits/app_attest_key_derivation/target/vk",
)
const CERT_CHAIN_FIXTURE = join(
  __dirname,
  "../../../../aztec-contracts/test/cert-chain/cert-chain-valid_dev.json",
)

// ── Helpers ──

function hexToBuffer(hex: string): Buffer {
  const normalized = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex
  return Buffer.from(normalized, "hex")
}

function loadArtifact(path: string): { abi: any[]; bytecode: `0x${string}` } {
  const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"))
  return { abi: raw.abi, bytecode: raw.bytecode.object as `0x${string}` }
}

async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../../aztec-contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

function bytesToField(bytes: number[]): Fr {
  return Fr.fromBufferReduce(Buffer.from(bytes))
}

function loadVkey(): Fr[] {
  const vkBuf = readFileSync(join(VK_DIR, "vk"))
  const fields: Fr[] = []
  for (let i = 0; i < 115; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  return fields
}

function loadProof(): Fr[] {
  const proofJson = JSON.parse(readFileSync(join(PROOF_DIR, "proof.json"), "utf-8"))
  return (proofJson.proof as string[]).map((hex: string) => Fr.fromHexString(hex))
}

async function deriveGrumpkinKey(fixture: any) {
  const skField = bytesToField(fixture.p256_private_key)
  const pkXField = bytesToField(fixture.credential_pk_x)
  const pkYField = bytesToField(fixture.credential_pk_y)
  const domainSep = new Fr(BigInt(KEY_DERIVATION_DOMAIN_SEP))

  const skGrumpkin = await poseidon2Hash([skField, pkXField, pkYField, domainSep])

  const schnorr = new Schnorr()
  const privateKey = GrumpkinScalar.fromBuffer(skGrumpkin.toBuffer())
  const pubKey = await schnorr.computePublicKey(privateKey)
  const buf = pubKey.toBuffer()

  return {
    privateKey,
    schnorr,
    publicKeyX: Fr.fromBuffer(Buffer.from(buf.subarray(0, 32))),
    publicKeyY: Fr.fromBuffer(Buffer.from(buf.subarray(32, 64))),
  }
}

async function computeVkeyHash(vkey: Fr[]): Promise<Fr> {
  return poseidon2Hash(vkey)
}

function signP256Approval(
  p256PrivKey: Uint8Array,
  userIdHashHex: string,
  tpkMHashHex: string,
  date: number,
  txIndex: number,
): string {
  const preimage = Buffer.alloc(70)
  hexToBuffer(userIdHashHex).copy(preimage, 0)
  hexToBuffer(tpkMHashHex).copy(preimage, 32)
  preimage.writeUInt32BE(date, 64)
  preimage.writeUInt16BE(txIndex, 68)

  const hash = createHash("sha256").update(preimage).digest()
  const p256Sig = p256.sign(hash, p256PrivKey)
  return Buffer.from(p256Sig.toCompactRawBytes()).toString("hex")
}

// ── Benchmark types ──

interface BenchmarkResult {
  flowName: string
  functionName: string
  baseEstimate: bigint
  fpcEstimate: bigint
  actualFee: bigint
  fpcCharged: bigint
  ratio: string
  nullifierCount: number
  noteHashCount: number
  privateLogCount: number
  publicDataWriteCount: number
}

function printResultsTable(results: BenchmarkResult[]) {
  const colWidths = {
    flow: 13,
    fn: 30,
    base: 15,
    fpc: 15,
    actual: 15,
    fpcCharged: 15,
    ratio: 7,
    nullifiers: 12,
    noteHashes: 12,
    privLogs: 11,
    pubWrites: 12,
  }

  const allWidths = Object.values(colWidths)
  const totalWidth = allWidths.reduce((a, b) => a + b, 0) + allWidths.length + 1

  const hr = (left: string, mid: string, right: string) =>
    `${left}${allWidths.map((w) => "─".repeat(w)).join(mid)}${right}`

  const pad = (s: string, w: number, right = false) =>
    right ? s.padStart(w - 2) + "  " : " " + s.padEnd(w - 1)

  console.log("\n" + "=".repeat(totalWidth))
  console.log("FEE ESTIMATION BENCHMARK")
  console.log("=".repeat(totalWidth))

  console.log(hr("┌", "┬", "┐"))
  console.log(
    `│${pad("Flow", colWidths.flow)}│${pad("Function", colWidths.fn)}│${pad("Base Estimate", colWidths.base, true)}│${pad("FPC Estimate", colWidths.fpc, true)}│${pad("Actual Fee", colWidths.actual, true)}│${pad("FPC Charged", colWidths.fpcCharged, true)}│${pad("Ratio", colWidths.ratio, true)}│${pad("Nullifiers", colWidths.nullifiers, true)}│${pad("Note Hashes", colWidths.noteHashes, true)}│${pad("Priv Logs", colWidths.privLogs, true)}│${pad("Pub Writes", colWidths.pubWrites, true)}│`,
  )
  console.log(hr("├", "┼", "┤"))

  for (const r of results) {
    console.log(
      `│${pad(r.flowName, colWidths.flow)}│${pad(r.functionName, colWidths.fn)}│${pad(r.baseEstimate.toString(), colWidths.base, true)}│${pad(r.fpcEstimate.toString(), colWidths.fpc, true)}│${pad(r.actualFee.toString(), colWidths.actual, true)}│${pad(r.fpcCharged.toString(), colWidths.fpcCharged, true)}│${pad(r.ratio, colWidths.ratio, true)}│${pad(r.nullifierCount.toString(), colWidths.nullifiers, true)}│${pad(r.noteHashCount.toString(), colWidths.noteHashes, true)}│${pad(r.privateLogCount.toString(), colWidths.privLogs, true)}│${pad(r.publicDataWriteCount.toString(), colWidths.pubWrites, true)}│`,
    )
  }

  console.log(hr("└", "┴", "┘"))
  console.log("=".repeat(totalWidth) + "\n")
}

// ── Test suite ──

describe("Fee Estimation Benchmark", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let fpcAddress: AztecAddress
  let tokenContract: Contract
  let tokenAddress: AztecAddress

  // Sponsor flow (backend-signed)
  let fpcService: MergeFPCService
  let p256PrivKey: Uint8Array
  let userIdHashHex: `0x${string}`
  let tpkMHashHex: `0x${string}`

  // ZK sponsor flow
  let certChainVkey: Fr[]
  let certChainProof: Fr[]
  let grumpkinPkX: Fr
  let grumpkinPkY: Fr
  let grumpkinPrivKey: GrumpkinScalar
  let schnorr: Schnorr
  let zkUserIdHashFr: Fr
  let tpkMHash: Fr

  // Incrementing txIndex counter for sponsor/sponsor_zk flows
  let txIndexCounter = 0

  // Accumulate results
  const results: BenchmarkResult[] = []

  beforeAll(async () => {
    // ── Load ZK cert chain fixture and derive keys ──
    const fixture = JSON.parse(readFileSync(CERT_CHAIN_FIXTURE, "utf-8"))
    certChainVkey = loadVkey()
    certChainProof = loadProof()

    const derived = await deriveGrumpkinKey(fixture)
    grumpkinPrivKey = derived.privateKey
    grumpkinPkX = derived.publicKeyX
    grumpkinPkY = derived.publicKeyY
    schnorr = derived.schnorr

    // Compute ZK userIdHash
    const p256PubUncompressed = Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(fixture.credential_pk_x),
      Buffer.from(fixture.credential_pk_y),
    ])
    const zkUserIdDigest = createHash("sha256").update(p256PubUncompressed).digest()
    zkUserIdHashFr = Fr.fromBufferReduce(zkUserIdDigest)

    // ── Setup Aztec sandbox ──
    const node = createAztecNodeClient(SANDBOX_URL)
    wallet = await ObsidionWalletTest.create(node)
    wallet.enableSimulatedSimulations()

    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await wallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )

    deployerAccount = accounts[0]
    recipientAccount = accounts[1]

    await wallet.registerSender(deployerAccount.getAddress())
    await wallet.registerSender(recipientAccount.getAddress())

    // Compute tpkMHash
    const keys = await deriveKeys(accountsData[0].secret)
    const tpkM = keys.publicKeys.masterTaggingPublicKey
    tpkMHash = await poseidon2Hash([tpkM.x, tpkM.y])
    tpkMHashHex = tpkMHash.toString() as `0x${string}`

    // ── Generate P256 keypair for backend sponsor flow ──
    p256PrivKey = p256.utils.randomPrivateKey()
    const p256PubKey = p256.getPublicKey(p256PrivKey, false)

    const userIdDigest = createHash("sha256").update(p256PubKey).digest()
    userIdHashHex = Fr.fromBufferReduce(userIdDigest).toString() as `0x${string}`

    // ── Deploy EnrollmentPortal to Anvil ──
    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const walletClient = createWalletClient({
      account: ANVIL_ACCOUNT,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const EnrollmentPortal = loadArtifact("out/EnrollmentPortal.sol/EnrollmentPortal.json")

    const deployHash = await walletClient.deployContract({
      account: ANVIL_ACCOUNT,
      chain: foundry,
      abi: EnrollmentPortal.abi,
      bytecode: EnrollmentPortal.bytecode,
      args: [ANVIL_ACCOUNT.address],
    })
    const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash })
    const enrollmentPortalAddress = deployReceipt.contractAddress!
    console.log("EnrollmentPortal deployed at:", enrollmentPortalAddress)

    // Enroll the test user
    const pubkeyX = `0x${Buffer.from(p256PubKey.slice(1, 33)).toString("hex")}` as `0x${string}`
    const pubkeyY = `0x${Buffer.from(p256PubKey.slice(33, 65)).toString("hex")}` as `0x${string}`

    const enrollHash = await walletClient.writeContract({
      address: enrollmentPortalAddress,
      abi: EnrollmentPortal.abi,
      functionName: "enrollUser",
      args: [userIdHashHex, pubkeyX, pubkeyY, tpkMHashHex, "0x"],
    })
    await publicClient.waitForTransactionReceipt({ hash: enrollHash })
    console.log("User enrolled on L1:", userIdHashHex)

    const enrollmentClient = new EnrollmentPortalClient(publicClient as any, enrollmentPortalAddress)

    // ── Create signer ──
    const signer = new MergeSigner(BACKEND_PRIVATE_KEY_BYTES)

    // ── Register sponsored FPC for bootstrapping ──
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
    deployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    // ── Setup L1 client for fee juice bridging ──
    const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const l1Client = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    const portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Client,
      createLogger("FeeJuice"),
    )

    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )

    // ── Deploy ObsidionFPC with BOTH operator Schnorr pubkey AND cert chain vkey hash ──
    const vkeyHash = await computeVkeyHash(certChainVkey)
    const fpcArtifact = await getObsidionFPCArtifact()
    const pubKey = await signer.getPublicKey()
    const pubKeyX = Fr.fromBuffer(pubKey.x)
    const pubKeyY = Fr.fromBuffer(pubKey.y)

    console.log("Deploying ObsidionFPC...")
    const deployment = ObsidionFPCContract.deploy(
      wallet,
      fpcArtifact,
      deployerAccount.getAddress(),
      pubKeyX,
      pubKeyY,
      vkeyHash,
    )

    const contract = await deployment.send(deployOptions)
    fpcAddress = contract.contract.address
    console.log("ObsidionFPC deployed at:", fpcAddress.toString())

    const instance = await wallet.node.getContract(fpcAddress)
    await wallet.pxe.registerContract({
      instance: instance!,
      artifact: fpcArtifact,
    })
    await wallet.pxe.registerContractClass(fpcArtifact)

    // ── Fund FPC with fee juice ──
    console.log("Bridging fee juice to ObsidionFPC...")
    const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

    await sendEmptyTxs(wallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(bridgeResult.messageHash), {
      timeoutSeconds: 120,
    })

    await feeJuiceContract.methods
      .claim(fpcAddress, bridgeResult.claimAmount, bridgeResult.claimSecret, bridgeResult.messageLeafIndex)
      .send({ from: deployerAccount.getAddress() })

    const fpcBalance = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: deployerAccount.getAddress() })
    console.log("ObsidionFPC fee juice balance:", fpcBalance.toString())

    // ── Create MergeFPCService ──
    const priceProvider = new StaticPriceProvider(1n, 1n)
    fpcService = new MergeFPCService(
      signer,
      fpcAddress,
      priceProvider,
      0,
      300,
      enrollmentClient,
      SPONSOR_GAS_BUFFER_PERCENT,
      deployerAccount.getAddress(),
    )

    // ── Deploy test token and mint to deployer ──
    const { contract: token } = await deployTestToken(
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      0n,
      undefined,
      "Test USDC",
      "USDC",
      18n,
      deployOptions,
    )
    tokenContract = token
    tokenAddress = token.address
    console.log("Token deployed:", tokenAddress.toString())

    const notes = 2n
    const share = INITIAL_TOKEN_BALANCE / notes
    for (let i = 0; i < notes; i++) {
      await tokenContract.methods
        .mint_to_private(deployerAccount.getAddress(), share)
        .send(deployOptions)
    }
    console.log("Minted", INITIAL_TOKEN_BALANCE.toString(), "tokens to deployer")
  })

  // ── Core benchmarking function ──

  async function estimateAndSend(
    flowName: string,
    functionName: string,
    buildPaymentMethod: (baseEstimate: bigint, gasSettings: GasSettings) => Promise<any>,
    interaction: ContractFunctionInteraction,
  ): Promise<BenchmarkResult> {
    const minFees = await wallet.node.getCurrentMinFees()
    const maxFeesPerGas = minFees

    // Pass 1 — base gas estimate (no FPC)
    const gasSettings = GasSettings.default({ maxFeesPerGas })
    const simResult = await interaction.simulate({
      from: deployerAccount.getAddress(),
      fee: { gasSettings, estimateGas: true, estimatedGasPadding: 0.1 },
    })
    const billedGas = simResult.estimatedGas!.gasLimits.add(simResult.estimatedGas!.teardownGasLimits)
    const baseEstimate = billedGas.computeFee(maxFeesPerGas).toBigInt()

    // Build payment method using the base estimate
    const paymentMethod = await buildPaymentMethod(baseEstimate, gasSettings)

    // Pass 2 — FPC gas estimate (with payment method)
    const simResult2 = await interaction.simulate({
      from: deployerAccount.getAddress(),
      fee: { paymentMethod, estimateGas: true },
    })
    const fpcBilledGas = simResult2.estimatedGas!.gasLimits.add(simResult2.estimatedGas!.teardownGasLimits)
    const fpcEstimate = fpcBilledGas.computeFee(maxFeesPerGas).toBigInt()

    // Check FPC balance before sending
    const fpcBalanceBefore: SimulationResult = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: deployerAccount.getAddress() })

    // Send the transaction
    const tx = await interaction.send({
      from: deployerAccount.getAddress(),
      fee: { paymentMethod },
    })

    // Check FPC balance after sending
    const fpcBalanceAfter: SimulationResult = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: deployerAccount.getAddress() })

    const actualFee = tx.receipt.transactionFee
    const fpcCharged = fpcBalanceBefore.result - fpcBalanceAfter.result
    const ratio = Number(actualFee) / Number(fpcEstimate)

    // Inspect tx effects via helper
    const inspection = await inspectTransaction(tx.receipt.txHash, wallet.node)

    const result: BenchmarkResult = {
      flowName,
      functionName,
      baseEstimate,
      fpcEstimate,
      actualFee: actualFee ?? 0n,
      fpcCharged: BigInt(fpcCharged) ?? 0n,
      ratio: `${ratio.toFixed(2)}x`,
      nullifierCount: inspection.nullifierCount,
      noteHashCount: inspection.noteHashCount,
      privateLogCount: inspection.privateLogCount,
      publicDataWriteCount: inspection.publicDataWriteCount,
    }

    console.log(`[${flowName}] ${functionName}: base=${baseEstimate} fpc=${fpcEstimate} actual=${actualFee} fpcCharged=${fpcCharged} ratio=${result.ratio} nullifiers=${inspection.nullifierCount} noteHashes=${inspection.noteHashCount}`)
    results.push(result)
    return result
  }

  // ── Payment method builders ──

  async function buildSponsorPM(baseEstimate: bigint, gasSettings: GasSettings) {
    const date = getUtcDateInt()
    const txIndex = txIndexCounter++

    const p256SigHex = signP256Approval(p256PrivKey, userIdHashHex, tpkMHashHex, date, txIndex)

    const approval = await fpcService.approveSponsor(
      userIdHashHex,
      tpkMHashHex,
      p256SigHex,
      baseEstimate,
      date,
    )

    return MergeFPCService.sponsorToPaymentMethod(approval, fpcAddress, gasSettings)
  }

  async function buildSponsorZkPM(baseEstimate: bigint, gasSettings: GasSettings) {
    const date = getUtcDateInt()
    const txIndex = txIndexCounter++

    const approvalHash = await poseidon2HashWithSeparator(
      [BigInt(date), BigInt(txIndex), zkUserIdHashFr, tpkMHash],
      SPONSOR_ZK_SELECTOR,
    )

    const signature = await schnorr.constructSignature(
      approvalHash.toBuffer(),
      grumpkinPrivKey,
    )
    const sigBytes = Array.from(signature.toBuffer())

    // Use a large buffer for ZK overhead
    const maxFee = baseEstimate * 200n

    return new ZKAppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      certChainVkey,
      certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      sigBytes,
      date,
      txIndex,
      zkUserIdHashFr,
      maxFee,
    )
  }

  async function buildQuotePM(baseEstimate: bigint, gasSettings: GasSettings) {
    const fjFeeAmount = BigInt(gasSettings.getFeeLimit().toString())

    const quote = await fpcService.getQuote(
      deployerAccount.getAddress(),
      tokenAddress,
      fjFeeAmount,
    )

    const quoteSigBytes = Array.from(Buffer.from(quote.signature, "hex"))

    return new QuoteFPCFeePaymentMethod(
      fpcAddress,
      deployerAccount.getAddress(), // operator
      tokenAddress,
      deployerAccount.getAddress(), // sender
      wallet,
      gasSettings,
      BigInt(quote.aaPaymentAmount),
      BigInt(quote.validUntil),
      quoteSigBytes,
    )
  }

  // ── Tests ──

  describe("sponsor flow", () => {
    it("mint_to_private", async () => {
      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)
      const result = await estimateAndSend("sponsor", "mint_to_private", buildSponsorPM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })

    it("transfer_private_to_private", async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      const result = await estimateAndSend("sponsor", "transfer_private_to_private", buildSponsorPM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })
  })

  describe("sponsor_zk flow", () => {
    it("mint_to_private", async () => {
      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)
      const result = await estimateAndSend("sponsor_zk", "mint_to_private", buildSponsorZkPM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })

    it("transfer_private_to_private", async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      const result = await estimateAndSend("sponsor_zk", "transfer_private_to_private", buildSponsorZkPM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })
  })

  // ── Benchmark (no-auth baseline) ──

  async function buildBenchmarkPM(baseEstimate: bigint, gasSettings: GasSettings) {
    return new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, baseEstimate)
  }

  describe("benchmark flow", () => {
    it("mint_to_private", async () => {
      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)
      const result = await estimateAndSend("benchmark", "mint_to_private", buildBenchmarkPM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })

    it("transfer_private_to_private", async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      const result = await estimateAndSend("benchmark", "transfer_private_to_private", buildBenchmarkPM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })
  })

  describe("quote flow", () => {
    it("mint_to_private", async () => {
      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)
      const result = await estimateAndSend("quote", "mint_to_private", buildQuotePM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })

    it("transfer_private_to_private", async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      const result = await estimateAndSend("quote", "transfer_private_to_private", buildQuotePM, interaction)
      expect(result.actualFee).toBeGreaterThan(0n)
    })
  })

  afterAll(() => {
    if (results.length > 0) {
      printResultsTable(results)
    }
  })
})
