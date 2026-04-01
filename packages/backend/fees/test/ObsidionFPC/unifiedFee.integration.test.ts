/**
 * Integration test: Unified /fee endpoint
 *
 * Tests the full flow via HTTP:
 * 1. POST /fees/api/fpc/fee with sponsor credentials → returns sponsor response
 * 2. Rate limit exhausted → same endpoint returns quote response (fallback)
 * 3. POST /fees/api/fpc/fee without sponsor credentials → returns quote response directly
 * 4. Non-rate-limit sponsor errors (not enrolled, bad sig) propagate as errors
 *
 * Uses createPaymentMethodFromResponse to build the payment method from the response,
 * then sends a real Aztec transaction.
 *
 * Requires a running Aztec sandbox (`aztec start --sandbox`) + Anvil (`anvil`).
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  L1_CHAIN_ID,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  createPaymentMethodFromResponse,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts"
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
import dotenv from "dotenv"
import express from "express"
import request from "supertest"

import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ObsidionFPCContract } from "../../../../aztec-contracts/src/artifacts/ObsidionFPC.js"
import { sendEmptyTxs } from "../../../../aztec-contracts/src/utils/helper.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { EnrollmentPortalClient } from "../../src/appAttest/enrollmentPortalClient.js"
import { MergeFPCService, MergeSigner } from "../../src/ObsidionFPC/index.js"
import { getUtcDateInt } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js"
import { normalizeHex } from "../../src/appAttest/hex.js"
import { userRateLimitStore, clearUserRateLimitStore } from "../../src/appAttest/rateLimiter.js"
import { createMergeFPCRouter } from "../../src/routes/mergeFPC.js"
import type { UnifiedFeeResponse } from "../../src/ObsidionFPC/types.js"

dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18
const SPONSOR_GAS_BUFFER_PERCENT = 10000
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const INITIAL_TOKEN_BALANCE = 100000000000000000000000000000n
const TRANSFER_AMOUNT = 10000n

// Deterministic test private key
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

const ANVIL_ACCOUNT = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })

const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "..", "l1-bridge")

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

/**
 * Helper: build P256 signature over (userIdHash || tpkMHash || date || txIndex)
 */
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

describe("Unified /fee endpoint integration", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let portalManager: L1FeeJuicePortalManager
  let fpcAddress: AztecAddress
  let tokenContract: Contract
  let tokenAddress: AztecAddress

  // Express app with the router mounted
  let app: express.Express

  // P256 test keypair
  let p256PrivKey: Uint8Array
  let userIdHashHex: `0x${string}`
  let tpkMHashHex: `0x${string}`

  beforeAll(async () => {
    clearUserRateLimitStore()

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

    // Generate test P256 keypair
    p256PrivKey = p256.utils.randomPrivateKey()
    const p256PubKey = p256.getPublicKey(p256PrivKey, false)

    const userIdDigest = createHash("sha256").update(p256PubKey).digest()
    userIdHashHex = Fr.fromBufferReduce(userIdDigest).toString() as `0x${string}`

    const keys = await deriveKeys(accountsData[0].secret)
    const tpkM = keys.publicKeys.masterTaggingPublicKey
    tpkMHashHex = (await poseidon2Hash([tpkM.x, tpkM.y])).toString() as `0x${string}`

    // --- Deploy EnrollmentPortal to Anvil ---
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

    const enrollmentClient = new EnrollmentPortalClient(
      publicClient as any,
      enrollmentPortalAddress,
    )

    // Create signer
    const signer = new MergeSigner(BACKEND_PRIVATE_KEY_BYTES)

    // Register sponsored FPC for bootstrapping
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

    // Setup L1 client for fee juice bridging
    const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const l1Client = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Client,
      createLogger("FeeJuice"),
    )

    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )

    // Deploy ObsidionFPC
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
      Fr.ZERO, // cert_chain_vkey_hash (not used in backend-based sponsor flow)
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

    // Fund ObsidionFPC with fee juice
    console.log("Bridging fee juice to ObsidionFPC...")
    const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

    await sendEmptyTxs(wallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(bridgeResult.messageHash), {
      timeoutSeconds: 120,
    })

    await feeJuiceContract.methods
      .claim(
        fpcAddress,
        bridgeResult.claimAmount,
        bridgeResult.claimSecret,
        bridgeResult.messageLeafIndex,
      )
      .send({ from: deployerAccount.getAddress() })

    const fpcBalance = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: deployerAccount.getAddress() })
    console.log("ObsidionFPC fee juice balance:", fpcBalance.toString())

    // Create MergeFPCService — operator = deployer for test simplicity
    const priceProvider = new StaticPriceProvider(1n, 1n)
    const fpcService = new MergeFPCService(
      signer,
      fpcAddress,
      priceProvider,
      0,
      300,
      enrollmentClient,
      SPONSOR_GAS_BUFFER_PERCENT,
      deployerAccount.getAddress(), // operatorAddress
    )

    // Mount the router on an express app for supertest
    app = express()
    app.use(express.json())
    app.use("/fees/api/fpc", createMergeFPCRouter(fpcService))

    // Deploy test token and mint to deployer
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

  describe("sponsor flow via /fee", () => {
    it("should return sponsor response when within rate limit", async () => {
      const date = getUtcDateInt()
      const txIndex = 0

      // Simulate to get a gas estimate
      const gasSettings = GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
      })
      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)
      const simResult = await interaction.simulate({
        from: deployerAccount.getAddress(),
        fee: { gasSettings, estimateGas: true, estimatedGasPadding: 0.1 },
      })
      const billedGas = simResult?.estimatedGas?.gasLimits.add(
        simResult?.estimatedGas?.teardownGasLimits,
      )
      const gasEstimate = billedGas?.computeFee(gasSettings.maxFeesPerGas).toBigInt()

      const p256SigHex = signP256Approval(p256PrivKey, userIdHashHex, tpkMHashHex, date, txIndex)

      const res = await request(app)
        .post("/fees/api/fpc/fee")
        .send({
          user: deployerAccount.getAddress().toString(),
          acceptedAsset: tokenAddress.toString(),
          fjAmount: gasEstimate?.toString(),
          userIdHash: userIdHashHex,
          tpkMHash: tpkMHashHex,
          p256Signature: p256SigHex,
          gasEstimate: gasEstimate?.toString(),
          date,
        })
        .expect(200)

      const body: UnifiedFeeResponse = res.body
      expect(body.flow).toBe("sponsor")
      if (body.flow === "sponsor") {
        expect(body.signature).toBeDefined()
        expect(body.txIndex).toBe(0)
        expect(body.date).toBe(date)
        expect(body.maxFee).toBeDefined()
        expect(body.userIdHash).toBeDefined()
      }
      console.log("Sponsor flow response:", body)

      // Build payment method from response and send a real tx
      const paymentMethod = createPaymentMethodFromResponse({
        response: body,
        fpcAddress,
        gasSettings,
        sender: deployerAccount.getAddress(),
        wallet,
      })

      const tx = await interaction.send({
        from: deployerAccount.getAddress(),
        fee: { paymentMethod },
      })
      expect(tx.receipt.txHash).toBeDefined()
      console.log(
        "Sponsor tx sent:",
        tx.receipt.txHash.toString(),
        "fee:",
        tx.receipt.transactionFee,
      )
    })
  })

  describe("rate limit fallback via /fee", () => {
    it("should fall back to quote when rate limit exhausted", async () => {
      // Exhaust rate limit
      const normalizedId = normalizeHex(userIdHashHex)
      const dateKey = `${normalizedId}:${getUtcDateInt()}`
      userRateLimitStore.set(dateKey, { count: 20, dateKey })

      const date = getUtcDateInt()
      const gasEstimate = 1000000n
      const p256SigHex = signP256Approval(p256PrivKey, userIdHashHex, tpkMHashHex, date, 20)

      const gasSettings = GasSettings.default({
        maxFeesPerGas: await wallet.node.getCurrentMinFees(),
      })
      const fjFeeAmount = BigInt(gasSettings.getFeeLimit().toString())

      const res = await request(app)
        .post("/fees/api/fpc/fee")
        .send({
          user: deployerAccount.getAddress().toString(),
          acceptedAsset: tokenAddress.toString(),
          fjAmount: fjFeeAmount.toString(),
          userIdHash: userIdHashHex,
          tpkMHash: tpkMHashHex,
          p256Signature: p256SigHex,
          gasEstimate: gasEstimate.toString(),
          date,
        })
        .expect(200)

      const body: UnifiedFeeResponse = res.body
      expect(body.flow).toBe("quote")
      if (body.flow === "quote") {
        expect(body.signature).toBeDefined()
        expect(body.acceptedAsset).toBe(tokenAddress.toString())
        expect(body.aaPaymentAmount).toBeDefined()
        expect(body.operatorAddress).toBe(deployerAccount.getAddress().toString())
      }
      console.log("Quote fallback response:", body)

      // Build payment method from response and send a real tx
      const paymentMethod = createPaymentMethodFromResponse({
        response: body,
        fpcAddress,
        gasSettings,
        sender: deployerAccount.getAddress(),
        wallet,
      })

      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )

      const tx = await interaction.send({
        from: deployerAccount.getAddress(),
        fee: { paymentMethod },
      })
      expect(tx.receipt.txHash).toBeDefined()
      console.log(
        "Quote fallback tx sent:",
        tx.receipt.txHash.toString(),
        "fee:",
        tx.receipt.transactionFee,
      )

      // Verify that the recipient's balance has increased by TRANSFER_AMOUNT
      const balance = await tokenContract.methods
        .balance_of_private(recipientAccount.getAddress())
        .simulate({ from: recipientAccount.getAddress() })
      expect(balance.result).toBe(TRANSFER_AMOUNT)
    })
  })

  describe("direct quote via /fee (no sponsor credentials)", () => {
    it("should return quote when no sponsor fields provided", async () => {
      const gasSettings = GasSettings.default({
        maxFeesPerGas: await wallet.node.getCurrentMinFees(),
      })
      const fjFeeAmount = BigInt(gasSettings.getFeeLimit().toString())

      const res = await request(app)
        .post("/fees/api/fpc/fee")
        .send({
          user: deployerAccount.getAddress().toString(),
          acceptedAsset: tokenAddress.toString(),
          fjAmount: fjFeeAmount.toString(),
        })
        .expect(200)

      const body: UnifiedFeeResponse = res.body
      expect(body.flow).toBe("quote")
      if (body.flow === "quote") {
        expect(body.operatorAddress).toBe(deployerAccount.getAddress().toString())
      }
      console.log("Direct quote response:", body)
    })
  })

  describe("error propagation via /fee", () => {
    it("should return 400 for missing required fields", async () => {
      const res = await request(app)
        .post("/fees/api/fpc/fee")
        .send({ user: deployerAccount.getAddress().toString() })
        .expect(400)

      expect(res.body.error).toContain("Missing required fields")
    })

    it("should return 404 for unenrolled user", async () => {
      // Use a fake userIdHash that isn't enrolled
      const fakeUserIdHash = "0x" + "ab".repeat(32)
      const fakeTpkMHash = "0x" + "cd".repeat(32)

      const res = await request(app)
        .post("/fees/api/fpc/fee")
        .send({
          user: deployerAccount.getAddress().toString(),
          acceptedAsset: tokenAddress.toString(),
          fjAmount: "1000000",
          userIdHash: fakeUserIdHash,
          tpkMHash: fakeTpkMHash,
          p256Signature: "00".repeat(64),
          gasEstimate: "1000000",
        })
        .expect(404)

      expect(res.body.error).toBe("User not enrolled")
    })

    it("should return 401 for invalid P256 signature", async () => {
      const date = getUtcDateInt()
      // Reset rate limit so we can test P256 validation
      clearUserRateLimitStore()

      const res = await request(app)
        .post("/fees/api/fpc/fee")
        .send({
          user: deployerAccount.getAddress().toString(),
          acceptedAsset: tokenAddress.toString(),
          fjAmount: "1000000",
          userIdHash: userIdHashHex,
          tpkMHash: tpkMHashHex,
          p256Signature: "00".repeat(64), // invalid sig
          gasEstimate: "1000000",
          date,
        })
        .expect(401)

      expect(res.body.error).toBe("Invalid P256 signature")
    })
  })
})
