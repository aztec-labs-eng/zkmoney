/**
 * PaylinkEmail FPC benchmark: measures deposit, claim, and refund costs
 * when using the real ObsidionFPC contract with three entrypoints:
 *   - benchmark (no-auth baseline, setup-only)
 *   - benchmark_teardown (no-auth baseline with teardown phase)
 *   - sponsor_zk (ZK cert chain proof + Schnorr signature)
 *
 * Prerequisites: aztec start --sandbox + anvil
 */

import { beforeAll, afterAll, it, describe, expect } from "vitest"
import {
  DEFAULT_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  setupAdditionalPXE,
  setupTest,
  restoreFetch,
  createJwtPayload,
  setupJwtMocking,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  APPLE_AUD,
} from "../../utils"
import { patchAndCompilePaylinkEmail } from "../../utils/patchPaylinkEmail"
import { BaseAccount } from "@aztec/aztec.js/account"
import { ContractService, DEFAULT_CONTRACTS, TokenService, TokenBridgeService, MethodOptions } from "../../../src"
import { L1_CHAIN_ID } from "../../../src/utils/constants.js"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { PaylinkService } from "../../../src/services/PaylinkService"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest"
import { EmailRegistryService } from "../../../src/services/EmailRegistryService"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { computeNonce } from "../../../src/email"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { readFileSync } from "fs"
import { resolve, join } from "path"
import { shouldProfile } from "../../utils/testFlags.js"
import { createMockAttestedLedger } from "../../utils/mockAttestedLedger.js"
import { inspectTransaction } from "../../utils/txInspector.js"
import { writeBenchmarkReport, BenchmarkEntry, profileStepsFor } from "../../utils/benchmarkReporter.js"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { GasSettings } from "@aztec/stdlib/gas"
import { ObsidionFPCContract } from "../../../src/artifacts/ObsidionFPC.js"
import { BenchmarkFeePaymentMethod } from "../../../src/feePaymentMethod/benchmark_fee_payment_method.js"
import { BenchmarkTeardownFeePaymentMethod } from "../../../src/feePaymentMethod/benchmark_teardown_fee_payment_method.js"
import { ZKAppAttestFeePaymentMethod } from "../../../src/feePaymentMethod/zk_app_attest_fee_payment_method.js"
import { sendEmptyTxs } from "../../../src/utils/helper.js"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { mnemonicToAccount } from "viem/accounts"
import { deriveKeys } from "@aztec/stdlib/keys"
import { poseidon2Hash as poseidon2HashFoundation } from "@aztec/foundation/crypto/poseidon"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { createLogger } from "@aztec/foundation/log"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { createHash } from "crypto"

const profile = shouldProfile()

// ── Constants ──

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const KEY_DERIVATION_DOMAIN_SEP = 0x41505041 // "APPA"
const SPONSOR_ZK_SELECTOR = 0x3c8872e1

const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

// Paths to ZK fixtures (relative to this file -> packages/aztec-contracts root)
const PROOF_DIR = resolve(__dirname, "../../../contracts/circuits/app_attest_key_derivation/target/proof")
const VK_DIR = resolve(__dirname, "../../../contracts/circuits/app_attest_key_derivation/target/vk")
const CERT_CHAIN_FIXTURE = resolve(__dirname, "../../fixtures/cert-chain/cert-chain-valid_dev.json")

// ── Helpers ──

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

async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

async function deriveGrumpkinKey(fixture: any) {
  const skField = bytesToField(fixture.p256_private_key)
  const pkXField = bytesToField(fixture.credential_pk_x)
  const pkYField = bytesToField(fixture.credential_pk_y)
  const domainSep = new Fr(BigInt(KEY_DERIVATION_DOMAIN_SEP))

  const skGrumpkin = await poseidon2HashFoundation([skField, pkXField, pkYField, domainSep])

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
  return poseidon2HashFoundation(vkey)
}

function getUtcDateInt(): number {
  const now = new Date()
  return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
}

// ── Test suite ──

describe("PaylinkEmail: FPC benchmark (ObsidionFPC)", () => {
  const benchmarkResults: BenchmarkEntry[] = []
  let wallet: ObsidionWalletTest
  let deployerAccount: BaseAccount
  let senderAccount: BaseAccount
  let recipientAccount: BaseAccount
  let contractService: ContractService
  let token: AztecAddress
  let tokenService: TokenService
  let node: AztecNode
  let paylinkService: PaylinkService
  let emailRegistryAddress: AztecAddress
  let receiverWallet: ObsidionWalletTest
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService
  let tokenInstance: ContractInstanceWithAddress
  let tokenArtifact: ContractArtifact
  let emailRegistryInstance: ContractInstanceWithAddress
  let emailRegistryArtifact: ContractArtifact
  let jwt: string
  let googleNoncePreimage: bigint
  let restorePatch: (() => void) | undefined
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let receiverSponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  // ObsidionFPC state
  let fpcAddress: AztecAddress
  let fpcArtifact: ContractArtifact

  // ZK sponsor state
  let certChainVkey: Fr[]
  let certChainProof: Fr[]
  let grumpkinPkX: Fr
  let grumpkinPkY: Fr
  let grumpkinPrivKey: GrumpkinScalar
  let schnorrInstance: Schnorr
  let zkUserIdHashFr: Fr

  // tpkMHash per account (sender + receiver)
  let senderTpkMHash: Fr
  let receiverTpkMHash: Fr

  // Incrementing txIndex counter to avoid nullifier collisions
  let txIndexCounter = 0

  const recipientEmail = "johnny@obsidion.xyz"

  beforeAll(async () => {
    // ── 1. Standard sandbox setup ──
    const {
      wallet: _wallet,
      accounts: _accounts,
      secretKeys,
      contractService: _contractService,
      sponsoredFeePaymentMethod: _fpm,
    } = await setupTest()

    wallet = _wallet
    deployerAccount = _accounts[DEFAULT_ACCOUNT_INDEX]
    senderAccount = _accounts[SENDER_ACCOUNT_INDEX]
    recipientAccount = _accounts[RECEIVER_ACCOUNT_INDEX]
    contractService = _contractService
    node = _wallet.node
    sponsoredFeePaymentMethod = _fpm

    const bootstrapDeployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    // ── 2. Load ZK cert chain fixtures ──
    const fixture = JSON.parse(readFileSync(CERT_CHAIN_FIXTURE, "utf-8"))
    certChainVkey = loadVkey()
    certChainProof = loadProof()

    // ── 3. Derive Grumpkin key from fixture ──
    const derived = await deriveGrumpkinKey(fixture)
    grumpkinPrivKey = derived.privateKey
    grumpkinPkX = derived.publicKeyX
    grumpkinPkY = derived.publicKeyY
    schnorrInstance = derived.schnorr

    // Compute ZK userIdHash from P256 public key
    const p256PubUncompressed = Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(fixture.credential_pk_x),
      Buffer.from(fixture.credential_pk_y),
    ])
    const zkUserIdDigest = createHash("sha256").update(p256PubUncompressed).digest()
    zkUserIdHashFr = Fr.fromBufferReduce(zkUserIdDigest)

    // Compute tpkMHash for sender
    const accountsData = await getInitialTestAccountsData()
    const senderKeys = await deriveKeys(accountsData[SENDER_ACCOUNT_INDEX].secret)
    const senderTpkM = senderKeys.publicKeys.masterTaggingPublicKey
    senderTpkMHash = await poseidon2HashFoundation([senderTpkM.x, senderTpkM.y])

    // ── 4. Deploy ObsidionFPC ──
    const vkeyHash = await computeVkeyHash(certChainVkey)
    fpcArtifact = await getObsidionFPCArtifact()

    // Derive operator Schnorr pubkey from BACKEND_PRIVATE_KEY_BYTES (same as feeBenchmark reference test)
    const operatorSchnorr = new Schnorr()
    const operatorPrivKey = GrumpkinScalar.fromBuffer(BACKEND_PRIVATE_KEY_BYTES)
    const operatorPubKey = await operatorSchnorr.computePublicKey(operatorPrivKey)
    const operatorPubBuf = operatorPubKey.toBuffer()
    const operatorPkX = Fr.fromBuffer(Buffer.from(operatorPubBuf.subarray(0, 32)))
    const operatorPkY = Fr.fromBuffer(Buffer.from(operatorPubBuf.subarray(32, 64)))

    console.log("Deploying ObsidionFPC...")
    const fpcDeployment = ObsidionFPCContract.deploy(
      wallet,
      fpcArtifact,
      deployerAccount.getAddress(),
      operatorPkX,
      operatorPkY,
      vkeyHash,
    )

    const fpcContract = await fpcDeployment.send(bootstrapDeployOptions)
    fpcAddress = fpcContract.contract.address
    console.log("ObsidionFPC deployed at:", fpcAddress.toString())

    const fpcInstance = await node.getContract(fpcAddress)
    await wallet.pxe.registerContract({
      instance: fpcInstance!,
      artifact: fpcArtifact,
    })
    await wallet.pxe.registerContractClass(fpcArtifact)

    // ── 5. Fund ObsidionFPC with fee juice via L1 bridge ──
    console.log("Bridging fee juice to ObsidionFPC...")
    const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const l1Client = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    const portalManager = await L1FeeJuicePortalManager.new(
      node,
      l1Client,
      createLogger("FeeJuice"),
    )

    const feeJuiceContract = FeeJuiceContract.at(
      (await node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )

    const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

    await sendEmptyTxs(wallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(node, Fr.fromHexString(bridgeResult.messageHash), {
      timeoutSeconds: 120,
    })

    await feeJuiceContract.methods
      .claim(fpcAddress, bridgeResult.claimAmount, bridgeResult.claimSecret, bridgeResult.messageLeafIndex)
      .send({ from: deployerAccount.getAddress() })

    const fpcBalance = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: deployerAccount.getAddress() })
    console.log("ObsidionFPC fee juice balance:", fpcBalance.toString())

    // ── 6. Deploy token, email registry, patch+compile paylink ──

    // Generate nonce preimages and compute nonces bound to recipientAccount's address
    googleNoncePreimage = Fr.random().toBigInt()
    const googleNonce = computeNonce(googleNoncePreimage, recipientAccount.getAddress().toBigInt())

    // Create JWT payloads with nonces bound to recipientAccount
    const jwtPayload = createJwtPayload(recipientEmail, googleNonce)
    const { jwt: _jwt } = setupJwtMocking(jwtPayload)
    jwt = _jwt

    tokenService = await TokenService.create(wallet, senderAccount, "USDC", createMockAttestedLedger())
    const bridgeService = await TokenBridgeService.create(wallet, senderAccount, tokenService)

    // Deploy bridge first (it will be the minter)
    const bridge = await bridgeService.deployBridge(
      senderAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount: senderAccount },
    )

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: bridge.address,
      deployerAccount: senderAccount,
    })
    token = tokenContract.address
    tokenArtifact = await contractService.getArtifactForContract("USDC")
    tokenInstance = (await node.getContract(token)!) as ContractInstanceWithAddress

    // Set token on bridge
    await bridgeService.setToken(tokenContract.address, { userAccount: senderAccount })

    // Deploy email registry
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )
    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    emailRegistryArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.emailRegistry)
    emailRegistryInstance = (await node.getContract(emailRegistryAddress)!) as ContractInstanceWithAddress
    await emailRegistryService.addAudToContract()

    // Patch PaylinkEmail with actual token + registry addresses and recompile
    restorePatch = await patchAndCompilePaylinkEmail({
      tokenAddress: token.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load fresh artifact from disk (bypasses vitest's cached static import)
    const artifactJsonPath = resolve(
      __dirname,
      "../../../src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    await wallet.setAccounts([senderAccount])

    const mockLedger = createMockAttestedLedger()

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      mockLedger,
    )

    // ── 7. Setup receiver PXE ──
    const receiverSetup = await setupAdditionalPXE(node)
    recipientAccount = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]
    receiverWallet = receiverSetup.wallet
    receiverSponsoredFeePaymentMethod = receiverSetup.sponsoredFeePaymentMethod

    // Compute tpkMHash for receiver
    const receiverKeys = await deriveKeys(accountsData[RECEIVER_ACCOUNT_INDEX].secret)
    const receiverTpkM = receiverKeys.publicKeys.masterTaggingPublicKey
    receiverTpkMHash = await poseidon2HashFoundation([receiverTpkM.x, receiverTpkM.y])

    receiverTokenService = await TokenService.create(receiverWallet, recipientAccount, "USDC", createMockAttestedLedger())

    // Register ObsidionFPC on receiver PXE
    await receiverWallet.pxe.registerContract({
      instance: fpcInstance!,
      artifact: fpcArtifact,
    })
    await receiverWallet.pxe.registerContractClass(fpcArtifact)

    // Register token + email registry on receiver PXE
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact: tokenArtifact,
    })
    await receiverWallet.pxe.registerContract({
      instance: emailRegistryInstance,
      artifact: emailRegistryArtifact,
    })
    await receiverWallet.setAccounts([recipientAccount])

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      recipientAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
      mockLedger,
    )

    // Mint tokens for the sender via bridge drip (human-readable amount)
    const dripTx = await bridgeService.dripToken("1000", {
      userAccount: senderAccount,
    })
    await dripTx.txPromise
  }, 600_000)

  afterAll(() => {
    restoreFetch()
    if (restorePatch) restorePatch()
    if (benchmarkResults.length > 0) {
      writeBenchmarkReport(benchmarkResults, "paylink-email-fpc-benchmark")
    }
  })

  // =============================================
  // Helper: build gas settings from node
  // =============================================

  async function getGasSettings(): Promise<GasSettings> {
    const minFees = await node.getCurrentMinFees()
    return GasSettings.default({ maxFeesPerGas: minFees })
  }

  // =============================================
  // benchmark flow (BenchmarkFeePaymentMethod)
  // =============================================

  describe("benchmark flow", () => {
    it("deposit -> claim (Google JWT) with benchmark FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)
      const receiverPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)

      const feeOptions = {
        sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: senderPaymentMethod } },
        profile,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: 0n,
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
        functionName: "deposit (google)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      // Verify not claimed
      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      // Claim via L2 with benchmark FPC
      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverFeeOptions = {
        sendOptions: { from: recipientAccount.getAddress(), fee: { paymentMethod: receiverPaymentMethod } },
        profile,
      }

      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        {
          provider: "google",
          jwt: jwt,
          nonce_preimage: googleNoncePreimage,
        },
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
        functionName: "claim (google)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString((await claimResult.txPromise).txHash)), node),
        ...profileStepsFor(receiverPaylinkService, profile),
      })

      const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)

      // Verify claimed after claim
      const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimedAfter).toBe(true)
    })

    it("deposit -> refund pre-claim with benchmark FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)

      const feeOptions = {
        sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: senderPaymentMethod } },
        profile,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      // Set claim window far in the future so we're in the grace period
      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      // Refund during grace period (gracePeriod = true -> refund_pre_claim)
      const refundPaymentMethod = new BenchmarkFeePaymentMethod(fpcAddress, gasSettings, maxFee)
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true, // grace period
        {
          sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: refundPaymentMethod } },
          profile,
        },
      )
      await refundResult.txHash
      await refundResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-fpc",
        functionName: "refund_pre_claim",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString((await refundResult.txPromise).txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceAfter = await tokenService.getBalance(senderAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)
    })
  })

  // =============================================
  // benchmark_teardown flow (BenchmarkTeardownFeePaymentMethod)
  // =============================================

  describe("benchmark_teardown flow", () => {
    it("deposit -> claim (Google JWT) with benchmark_teardown FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkTeardownFeePaymentMethod(fpcAddress, gasSettings, maxFee)
      const receiverPaymentMethod = new BenchmarkTeardownFeePaymentMethod(fpcAddress, gasSettings, maxFee)

      const feeOptions = {
        sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: senderPaymentMethod } },
        profile,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: 0n,
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
        functionName: "deposit (google)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      // Verify not claimed
      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      // Claim via L2 with benchmark_teardown FPC
      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverFeeOptions = {
        sendOptions: { from: recipientAccount.getAddress(), fee: { paymentMethod: receiverPaymentMethod } },
        profile,
      }

      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        {
          provider: "google",
          jwt: jwt,
          nonce_preimage: googleNoncePreimage,
        },
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
        functionName: "claim (google)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString((await claimResult.txPromise).txHash)), node),
        ...profileStepsFor(receiverPaylinkService, profile),
      })

      const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)

      // Verify claimed after claim
      const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimedAfter).toBe(true)
    })

    it("deposit -> refund pre-claim with benchmark_teardown FPC", async () => {
      const gasSettings = await getGasSettings()
      const maxFee = gasSettings.getFeeLimit().toBigInt()
      const senderPaymentMethod = new BenchmarkTeardownFeePaymentMethod(fpcAddress, gasSettings, maxFee)

      const feeOptions = {
        sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: senderPaymentMethod } },
        profile,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      // Set claim window far in the future so we're in the grace period
      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      // Refund during grace period (gracePeriod = true -> refund_pre_claim)
      const refundPaymentMethod = new BenchmarkTeardownFeePaymentMethod(fpcAddress, gasSettings, maxFee)
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true, // grace period
        {
          sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: refundPaymentMethod } },
          profile,
        },
      )
      await refundResult.txHash
      await refundResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-benchmark-teardown-fpc",
        functionName: "refund_pre_claim",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString((await refundResult.txPromise).txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceAfter = await tokenService.getBalance(senderAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)
    })
  })

  // =============================================
  // sponsor_zk flow (ZKAppAttestFeePaymentMethod)
  // =============================================

  describe("sponsor_zk flow", () => {
    async function buildZkPaymentMethod(tpkMHash: Fr): Promise<ZKAppAttestFeePaymentMethod> {
      const gasSettings = await getGasSettings()
      const date = getUtcDateInt()
      const txIndex = txIndexCounter++

      const approvalHash = await poseidon2HashWithSeparator(
        [BigInt(date), BigInt(txIndex), zkUserIdHashFr, tpkMHash],
        SPONSOR_ZK_SELECTOR,
      )

      const signature = await schnorrInstance.constructSignature(
        approvalHash.toBuffer(),
        grumpkinPrivKey,
      )
      const sigBytes = Array.from(signature.toBuffer())

      // Use a large buffer for ZK overhead
      const baseEstimate = gasSettings.getFeeLimit().toBigInt()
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

    it("deposit -> claim (Google JWT) with sponsor_zk FPC", async () => {
      const senderPaymentMethod = await buildZkPaymentMethod(senderTpkMHash)
      const feeOptions = {
        sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: senderPaymentMethod } },
        profile,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: 0n,
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
        functionName: "deposit (google)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      // Verify not claimed
      const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimed).toBe(false)

      // Claim via L2 with sponsor_zk FPC (using receiver's tpkMHash)
      const balanceBefore = await receiverTokenService.getBalance(recipientAccount)

      const receiverPaymentMethod = await buildZkPaymentMethod(receiverTpkMHash)
      const receiverFeeOptions = {
        sendOptions: { from: recipientAccount.getAddress(), fee: { paymentMethod: receiverPaymentMethod } },
        profile,
      }

      const claimResult = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams,
        {
          provider: "google",
          jwt: jwt,
          nonce_preimage: googleNoncePreimage,
        },
        receiverFeeOptions,
      )
      await claimResult.txHash
      await claimResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
        functionName: "claim (google)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString((await claimResult.txPromise).txHash)), node),
        ...profileStepsFor(receiverPaylinkService, profile),
      })

      const balanceAfter = await receiverTokenService.getBalance(recipientAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)

      // Verify claimed after claim
      const isClaimedAfter = await receiverPaylinkService.isPaylinkClaimed(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.initHash,
        paylinkParams.secret,
      )
      expect(isClaimedAfter).toBe(true)
    })

    it("deposit -> refund pre-claim with sponsor_zk FPC", async () => {
      const senderPaymentMethod = await buildZkPaymentMethod(senderTpkMHash)
      const feeOptions = {
        sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: senderPaymentMethod } },
        profile,
      }

      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      // Set claim window far in the future so we're in the grace period
      const paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: 1000000n,
          hash: commitment,
          token: token,
          registry_address: emailRegistryAddress,
          from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
        feeOptions,
      )

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
        functionName: "deposit (refund_pre_claim)",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString(paylinkParams.txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceBefore = await tokenService.getBalance(senderAccount)

      // Refund during grace period with sponsor_zk FPC
      const refundPaymentMethod = await buildZkPaymentMethod(senderTpkMHash)
      const refundResult = await paylinkService.refundPaylink(
        DEFAULT_CONTRACTS.paylinkEmail,
        paylinkParams.secret,
        paylinkParams.initHash,
        paylinkParams.ciphertext,
        new TxHash(Fr.fromString(paylinkParams.txHash)),
        true, // grace period
        {
          sendOptions: { from: senderAccount.getAddress(), fee: { paymentMethod: refundPaymentMethod } },
          profile,
        },
      )
      await refundResult.txHash
      await refundResult.txPromise

      benchmarkResults.push({
        flowName: "paylink-email-sponsor-zk-fpc",
        functionName: "refund_pre_claim",
        txInspection: await inspectTransaction(new TxHash(Fr.fromString((await refundResult.txPromise).txHash)), node),
        ...profileStepsFor(paylinkService, profile),
      })

      const balanceAfter = await tokenService.getBalance(senderAccount)
      expect(balanceAfter).toBeGreaterThan(balanceBefore)
    })
  })
})
