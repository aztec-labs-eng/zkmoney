/**
 * Integration test: Sponsor Rate Limit Exhaustion → Quote Fallback
 *
 * Exercises the real user journey:
 * 1. User sends sponsored transactions (free, rate-limited to 20/day)
 * 2. Rate limit is exhausted
 * 3. User seamlessly falls back to quote-based payment (pays in tokens)
 *
 * Requires a running Aztec sandbox (`aztec start --sandbox`) + Anvil (`anvil`).
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  L1_CHAIN_ID,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  FPCPaymentType,
  QuoteFPCFeePaymentMethod,
} from "@obsidion/sdk" // eslint-disable-line @typescript-eslint/no-unused-vars
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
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

import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ObsidionFPCContract } from "../../../../aztec-contracts/src/artifacts/ObsidionFPC.js"
import { sendEmptyTxs } from "../../../../aztec-contracts/src/utils/helper.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { EnrollmentPortalClient } from "../../src/appAttest/enrollmentPortalClient.js"
import { MergeFPCService, MergeSigner } from "../../src/ObsidionFPC/index.js"
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js"
import { normalizeHex } from "../../src/appAttest/hex.js"
import { getUtcDateInt } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { userRateLimitStore, clearUserRateLimitStore } from "../../src/appAttest/rateLimiter.js"
import type { SponsorResponse } from "../../src/ObsidionFPC/types.js"
import { profileInteraction } from "../utils.js"

dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18
const SPONSOR_GAS_BUFFER_PERCENT = 10000
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const INITIAL_TOKEN_BALANCE = 100000000000000000000000000000n
const TRANSFER_AMOUNT = 10000n

// Deterministic test private key (same as fixture generator)
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

const ANVIL_ACCOUNT = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })

// Load Forge artifacts
const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "..", "l1-bridge")

function hexToBuffer(hex: string): Buffer {
  const normalized = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex
  return Buffer.from(normalized, "hex")
}

function loadArtifact(path: string): { abi: any[]; bytecode: `0x${string}` } {
  const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"))
  return { abi: raw.abi, bytecode: raw.bytecode.object as `0x${string}` }
}

// Load ObsidionFPC artifact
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

/**
 * Helper: simulate a tx to estimate gas, then request a sponsor approval
 * and return the payment method + send options.
 */
async function simulateAndApprove(opts: {
  interaction: any
  from: AztecAddress
  wallet: ObsidionWalletTest
  sponsoredFeePaymentMethod: any
  fpcService: MergeFPCService
  fpcAddress: AztecAddress
  p256PrivKey: Uint8Array
  userIdHashHex: `0x${string}`
  tpkMHashHex: `0x${string}`
  date: number
  txIndex: number
}): Promise<{ sendOptions: SendInteractionOptions; approval: SponsorResponse }> {
  // 1. Simulate with sponsored fee to estimate gas
  const gasSettings = GasSettings.default({
    maxFeesPerGas: (await opts.wallet.node.getCurrentMinFees()).mul(1.5),
  })

  const simResult = await opts.interaction.simulate({
    from: opts.from,
    fee: {
      gasSettings,
      estimateGas: true,
      estimatedGasPadding: 0.1,
    },
  })

  // 2. Compute gas estimate from simulation
  const billedGas = simResult.estimatedGas.gasLimits.add(simResult.estimatedGas.teardownGasLimits)
  const gasEstimate = billedGas.computeFee(gasSettings.maxFeesPerGas).toBigInt()
  console.log("Gas estimate:", gasEstimate)

  // 3. Sign P256 approval
  const p256SigHex = signP256Approval(
    opts.p256PrivKey,
    opts.userIdHashHex,
    opts.tpkMHashHex,
    opts.date,
    opts.txIndex,
  )

  // 4. Backend verifies P256, computes maxFee, Schnorr-signs
  const approval = await opts.fpcService.approveSponsor(
    opts.userIdHashHex,
    opts.tpkMHashHex,
    p256SigHex,
    gasEstimate,
    opts.date,
  )
  const expectedMaxFee = gasEstimate + (gasEstimate * BigInt(SPONSOR_GAS_BUFFER_PERCENT)) / 100n
  expect(BigInt(approval.maxFee)).toBe(expectedMaxFee)

  // 5. Build fee payment method from approval
  const paymentMethod = MergeFPCService.sponsorToPaymentMethod(
    approval,
    opts.fpcAddress,
    gasSettings,
  )

  // simulate again with the payment method
  const simResult2 = await opts.interaction.simulate({
    from: opts.from,
    fee: {
      paymentMethod,
      estimateGas: true,
    },
  })
  const gasEstimate2 = simResult2.estimatedGas.gasLimits
    .add(simResult2.estimatedGas.teardownGasLimits)
    .computeFee(gasSettings.maxFeesPerGas)
    .toBigInt()
  console.log("gasEstimate2:", gasEstimate2)

  return {
    sendOptions: {
      from: opts.from,
      fee: { paymentMethod },
    },
    approval,
  }
}

describe("Sponsor → Quote Fallback Integration", () => {
  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let portalManager: L1FeeJuicePortalManager
  let fpcAddress: AztecAddress
  let fpcArtifact: ContractArtifact
  let tokenContract: Contract
  let tokenAddress: AztecAddress
  let sponsoredFeePaymentMethod: any

  // L1 enrollment state
  let enrollmentClient: EnrollmentPortalClient
  let fpcService: MergeFPCService

  // P256 test keypair
  let p256PrivKey: Uint8Array
  let userIdHashHex: `0x${string}`
  let tpkMHashHex: `0x${string}`

  beforeAll(async () => {
    // Clear rate limit store for a clean state
    clearUserRateLimitStore()

    // --- Setup Aztec sandbox ---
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

    // Register senders
    await wallet.registerSender(deployerAccount.getAddress())
    await wallet.registerSender(recipientAccount.getAddress())

    // Generate test P256 keypair
    p256PrivKey = p256.utils.randomPrivateKey()
    const p256PubKey = p256.getPublicKey(p256PrivKey, false) // uncompressed 65 bytes

    // Compute userIdHash = SHA256(uncompressed pubkey)
    const userIdDigest = createHash("sha256").update(p256PubKey).digest()
    userIdHashHex = Fr.fromBufferReduce(userIdDigest).toString() as `0x${string}`

    // Compute tpkMHash from the account's master tagging public key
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
      args: [
        userIdHashHex,
        pubkeyX,
        pubkeyY,
        tpkMHashHex,
        "0x", // attestationData (unused in v1)
      ],
    })
    await publicClient.waitForTransactionReceipt({ hash: enrollHash })
    console.log("User enrolled on L1:", userIdHashHex)

    // Create EnrollmentPortalClient
    enrollmentClient = new EnrollmentPortalClient(publicClient as any, enrollmentPortalAddress)

    // Create MergeSigner and MergeFPCService
    const signer = new MergeSigner(BACKEND_PRIVATE_KEY_BYTES)

    // Register sponsored FPC for bootstrapping
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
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

    // Deploy the ObsidionFPC contract
    fpcArtifact = await getObsidionFPCArtifact()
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

    // Register with PXE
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

    // Create MergeFPCService with StaticPriceProvider (1:1, 0 fee bips for simplicity)
    const priceProvider = new StaticPriceProvider(1n, 1n)
    fpcService = new MergeFPCService(
      signer,
      fpcAddress,
      priceProvider,
      0, // feeBips — no margin for simplicity
      300, // validitySeconds
      enrollmentClient,
      SPONSOR_GAS_BUFFER_PERCENT,
    )

    // Deploy test token and mint to deployer (who acts as the user for sponsor flow)
    // and to recipient (who acts as the user for quote flow)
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

    // Mint tokens to deployer in 2 notes to avoid the single-note spending issue
    const notes = 2n
    const share = INITIAL_TOKEN_BALANCE / notes
    for (let i = 0; i < notes; i++) {
      await tokenContract.methods
        .mint_to_private(deployerAccount.getAddress(), share)
        .send(deployOptions)
    }
    console.log(
      "Minted",
      INITIAL_TOKEN_BALANCE.toString(),
      "tokens to deployer in",
      Number(notes),
      "notes",
    )
  })

  describe("Sponsor flow", () => {
    it("should send a sponsored tx (txIndex=0)", async () => {
      const date = getUtcDateInt()
      const txIndex = 0

      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)

      const { sendOptions, approval } = await simulateAndApprove({
        interaction,
        from: deployerAccount.getAddress(),
        wallet,
        sponsoredFeePaymentMethod,
        fpcService,
        fpcAddress,
        p256PrivKey,
        userIdHashHex,
        tpkMHashHex,
        date,
        txIndex,
      })

      expect(approval.txIndex).toBe(0)
      console.log("Sponsored tx (txIndex=0), maxFee:", approval.maxFee)

      await profileInteraction(interaction, sendOptions)
      const tx = await interaction.send(sendOptions)
      console.log("tx fee:", tx.receipt.transactionFee)
    })

    it("should send a second sponsored tx (txIndex=1)", async () => {
      const date = getUtcDateInt()
      const txIndex = 1

      const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)

      const { sendOptions, approval } = await simulateAndApprove({
        interaction,
        from: deployerAccount.getAddress(),
        wallet,
        sponsoredFeePaymentMethod,
        fpcService,
        fpcAddress,
        p256PrivKey,
        userIdHashHex,
        tpkMHashHex,
        date,
        txIndex,
      })

      expect(approval.txIndex).toBe(1)
      console.log("Sponsored tx (txIndex=1), maxFee:", approval.maxFee)

      await profileInteraction(interaction, sendOptions)
      const tx = await interaction.send(sendOptions)
      console.log("tx fee:", tx.receipt.transactionFee)
    })
  })

  describe("Rate limit exhaustion → quote fallback", () => {
    it("should reject sponsor after hitting limit", async () => {
      // Directly set rate limit store count to 20 (MAX_DAILY_TX) to simulate exhaustion
      const normalizedId = normalizeHex(userIdHashHex)
      const dateKey = `${normalizedId}:${getUtcDateInt()}`
      userRateLimitStore.set(dateKey, { count: 20, dateKey })

      const date = getUtcDateInt()
      const gasEstimate = 1000000n

      const p256SigHex = signP256Approval(p256PrivKey, userIdHashHex, tpkMHashHex, date, 20)

      await expect(
        fpcService.approveSponsor(userIdHashHex, tpkMHashHex, p256SigHex, gasEstimate, date),
      ).rejects.toThrow("Daily transaction limit exceeded")
    })

    it("should fall back to quote flow after sponsor exhaustion", async () => {
      // Rate limit is still active from the previous test — getQuote should work regardless
      const gasSettings = GasSettings.default({
        maxFeesPerGas: await wallet.node.getCurrentMinFees(),
      })
      const fjFeeLimitRaw = gasSettings.getFeeLimit()
      const fjFeeAmount = BigInt(fjFeeLimitRaw.toString())

      // Get a quote from the service
      const quote = await fpcService.getQuote(
        deployerAccount.getAddress(),
        tokenAddress,
        fjFeeAmount,
      )
      console.log("Quote:", quote)
      expect(quote).toBeDefined()
      expect(quote.signature).toBeDefined()
      expect(quote.acceptedAsset).toBe(tokenAddress.toString())

      // Build the QuoteFPCFeePaymentMethod from the quote
      const quoteSigBytes = Array.from(Buffer.from(quote.signature, "hex"))
      const paymentMethod = new QuoteFPCFeePaymentMethod(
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

      // Check balance before transfer
      const balanceBefore = await tokenContract.methods
        .balance_of_private(deployerAccount.getAddress())
        .simulate({ from: deployerAccount.getAddress() })
      console.log("Deployer token balance before:", balanceBefore)

      // Send a token transfer using the quote payment method
      const sendOptions: SendInteractionOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod },
      }

      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )

      await interaction.simulate({ from: deployerAccount.getAddress() })
      const tx = await interaction.send(sendOptions)
      expect(tx).toBeDefined()
      expect(tx.receipt.txHash).toBeDefined()
      console.log("Quote flow tx hash:", tx.receipt.txHash.toString())
      console.log("Quote flow tx fee:", tx.receipt.transactionFee)

      // Verify balances after transfer
      const balanceAfter = await tokenContract.methods
        .balance_of_private(deployerAccount.getAddress())
        .simulate({ from: deployerAccount.getAddress() })
      console.log("Deployer token balance after:", balanceAfter)

      const recipientBalance = await tokenContract.methods
        .balance_of_private(recipientAccount.getAddress())
        .simulate({ from: recipientAccount.getAddress() })
      console.log("Recipient token balance:", recipientBalance)

      // In this test topology, sender === operator (both deployer), so quote fee payment is a
      // self-transfer with zero net balance impact for deployer. Only the user transfer reduces
      // deployer balance.
      const expectedBalance = balanceBefore.result - TRANSFER_AMOUNT
      expect(balanceAfter.result).toBe(expectedBalance)
      expect(recipientBalance.result).toBe(TRANSFER_AMOUNT)
    })
  })
})
