/**
 * Wrong Deposit Detection + Client-Side Reclaim Test
 *
 * Tests that POST /sweep rejects deposits with wrong amount or wrong token,
 * and that the user can reclaim misdeposited funds using their derived L1
 * private key (EIP-7702 delegation does not revoke private key signing).
 *
 * Flow:
 *   beforeAll  – setupBridgeTestInfra(), JWT mock, email registry, paylink
 *                with FUTURE timestamps, compute deposit EOA, deploy a second
 *                MockERC20 ("wrong token"), start HTTP server
 *   test 1     – POST /setup (register the deposit EOA)
 *   test 2     – Wrong amount: fund EOA with 50 tokens (expected 100), POST /sweep → 400
 *   test 3     – Client reclaim (wrong amount): derive L1 key, transfer 50 tokens back
 *   test 4     – Wrong token: mint 100 wrong tokens to deposit EOA, POST /sweep → 400
 *   test 5     – Client reclaim (wrong token): transfer wrong tokens back
 *   test 6     – Correct deposit: fund EOA with 100 correct tokens, POST /sweep → 200
 *
 * Prerequisites:
 *   aztec start --local-network
 */

// TODO: deprecated until procos updates to the paylink

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import type { Server } from "http"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { getContractInstanceFromInstantiationParams } from "@aztec/aztec.js/contracts"
import { deriveKeys } from "@aztec/aztec.js/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"

import {
  mintTestTokens,
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
} from "@obsidion/l1-bridge"
import { PaylinkService, EmailRegistryService, DEFAULT_CONTRACTS } from "@obsidion/sdk"
import { createJwtPayload, setupJwtMocking } from "../../../aztec-contracts/test/utils/email.js"

import { createApp } from "../app.js"
import { relayerState } from "../src/RelayerState.js"

import {
  setupBridgeTestInfra,
  type BridgeTestContext,
  DEPOSIT_AMOUNT,
  L1_RPC_URL,
  balanceOfAbi,
} from "./helpers/bridgeTestHarness.js"

// ── Helpers ──────────────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/** Load the MockERC20 Foundry artifact (same one used in deploy.ts) */
function loadMockERC20Artifact(): { abi: any; bytecode: `0x${string}` } {
  const artifactPath = join(
    __dirname,
    "..",
    "..",
    "..",
    "l1-bridge",
    "out",
    "BridgePolicy.t.sol",
    "MockERC20.json",
  )
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object as `0x${string}`,
  }
}

const transferAbi = [
  {
    name: "transfer",
    type: "function",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
  },
] as const

const mintAbi = [
  {
    name: "mint",
    type: "function",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
    stateMutability: "nonpayable",
  },
] as const

/** Poll a job until done or failed */
async function pollJob(
  baseUrl: string,
  path: string,
  timeoutMs = 300_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/${path}`)
    const data = (await res.json()) as Record<string, unknown>
    if (data.status === "done") return data
    if (data.status === "failed") throw new Error(`Job failed: ${data.error}`)
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`Timed out polling ${path}`)
}

// ── Constants ────────────────────────────────────────────────────────────────

/** Half the expected deposit — used for the "wrong amount" test */
const WRONG_AMOUNT = DEPOSIT_AMOUNT / 2n

// ── Test suite ───────────────────────────────────────────────────────────────

describe("E2E: Wrong deposit detection + client-side reclaim", () => {
  let ctx: BridgeTestContext

  // Paylink state
  let emailRegistryAddress: AztecAddress
  let paylinkAddress: AztecAddress
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr
  let restoreJwtFetch: (() => void) | undefined

  let paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
  }

  let senderHash: string

  // Test user
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0
  let depositEOA: `0x${string}`

  // Wrong token
  let wrongTokenAddress: `0x${string}`

  // HTTP server
  let server: Server
  let baseUrl: string

  // Sweep body template (filled in beforeAll)
  let sweepBody: Record<string, unknown>

  afterAll(async () => {
    if (restoreJwtFetch) restoreJwtFetch()
    await new Promise<void>((resolve, reject) => {
      if (!server) return resolve()
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  beforeAll(async () => {
    ctx = await setupBridgeTestInfra()
    if (!ctx.infraAvailable) return

    // ── JWT mocking + email registry ────────────────────────────────────────
    const GOOGLE_CLIENT_ID = "obsidion-wallet.apps.googleusercontent.com"
    const APPLE_AUD = "signin.obsidion.xyz"
    const BACKEND_URL = "http://localhost:5010/email"
    const networkID = poseidon2Hash([BigInt(await ctx.aztecNode.getBlockNumber())])

    const emailRegistryService = new EmailRegistryService(
      ctx.obsidionWallet,
      ctx.adminAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )

    const dummyPayload = createJwtPayload("wrong-deposit-test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(dummyPayload)
    restoreJwtFetch = mockSetup.restoreFetch

    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
      sendOptions: {
        from: ctx.adminAccount.getAddress(),
        fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
      },
    })
    emailRegistryAddress = emailRegistry.address

    // ── Paylink setup with FUTURE timestamps ──────────────────────────────
    const paylinkService = new PaylinkService(
      ctx.obsidionWallet,
      ctx.adminAccount,
      ctx.tokenService,
      ctx.contractService,
      emailRegistryAddress,
    )

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, {
      email: "wrong-deposit-test@obsidion.xyz",
    })

    const now = Math.floor(Date.now() / 1000)
    paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: ctx.l2TokenAddress,
      from_claimable: BigInt(now - 3600), // 1h ago (already claimable)
      until_claimable: BigInt(now + 7200), // 2h from now (not expired)
      registry_address: emailRegistryAddress,
    }

    senderHash = poseidon2Hash([BigInt(ctx.funderWallet.account.address)]).toString()

    paylinkSecret = Fr.random()
    const artifact = await ctx.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        paylinkArgs.amount,
        paylinkArgs.hash,
        paylinkArgs.token,
        paylinkArgs.registry_address,
        paylinkArgs.from_claimable,
        paylinkArgs.until_claimable,
        new Fr(BigInt(senderHash)),
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: ctx.l2BridgeAddress,
    })
    await ctx.obsidionWallet.registerContract(paylinkInstance, artifact, paylinkSecret)
    paylinkAddress = paylinkInstance.address
    console.log(`   Paylink address: ${paylinkAddress.toString()}`)

    // ── Compute deposit EOA ─────────────────────────────────────────────────
    depositEOA = ctx.bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    // ── Deploy a second MockERC20 ("wrong token") ───────────────────────────
    const mockArtifact = loadMockERC20Artifact()
    const deployHash = await ctx.relayerWallet.deployContract({
      account: ctx.relayerWallet.account,
      chain: foundry,
      abi: mockArtifact.abi,
      bytecode: mockArtifact.bytecode,
      args: [],
    })
    const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash: deployHash })
    wrongTokenAddress = receipt.contractAddress!
    console.log(`   Wrong token (MockERC20): ${wrongTokenAddress}`)

    // ── Build sweep body template ───────────────────────────────────────────
    sweepBody = {
      eoaAddress: depositEOA,
      recipient: paylinkAddress.toString(),
      derivationIndex: DERIVATION_INDEX,
      claimPrivate: true,
      commitment: paylinkArgs.hash.toString(),
      fromClaimable: paylinkArgs.from_claimable.toString(),
      untilClaimable: paylinkArgs.until_claimable.toString(),
      registryAddress: paylinkArgs.registry_address.toString(),
      paylinkSecret: paylinkSecret.toString(),
      paylinkAmount: paylinkArgs.amount.toString(),
      paylinkToken: paylinkArgs.token.toString(),
      senderHash,
      l1SenderAddress: ctx.funderWallet.account.address,
    }

    // ── Start Express server ────────────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STARTING HTTP SERVER")
    console.log("=".repeat(60))

    const app = createApp(ctx.bridgeService)
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as { port: number }
        baseUrl = `http://localhost:${addr.port}`
        console.log(`   HTTP server listening at ${baseUrl}`)
        resolve()
      })
    })

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZATION COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 300_000)

  // ── Test 1: POST /setup ──────────────────────────────────────────────────

  it("should setup deposit EOA via POST /setup", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n POST /setup")

    // Fund the deposit EOA with ETH for gas *before* setup. After EIP-7702 setup the
    // EOA has contract code and plain ETH transfers to it revert, so we must fund first.
    const ethFundHash = await ctx.funderWallet.sendTransaction({
      to: depositEOA,
      value: 10n ** 18n, // 1 ETH
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: ethFundHash })
    console.log(`   Funded deposit EOA with 1 ETH for gas (before setup)`)

    const signatures = await ctx.bridgeService.createSetupSignatures(
      USER_SECRET_KEY,
      paylinkAddress,
      DERIVATION_INDEX,
    )

    const res = await fetch(`${baseUrl}/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(signatures, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
    })

    expect(res.status).toBe(200)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.eoaAddress).toBe(depositEOA)

    console.log(`   EOA: ${data.eoaAddress}`)
  }, 120_000)

  // ── Test 2: Wrong amount → HTTP 400 ──────────────────────────────────────

  it("should reject sweep when deposit amount is wrong", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Wrong amount test")

    // Fund with WRONG_AMOUNT (half of expected)
    const funderAddress = ctx.funderWallet.account.address
    await mintTestTokens(
      ctx.funderWallet,
      ctx.publicClient,
      ctx.l1TokenAddress,
      funderAddress,
      WRONG_AMOUNT,
    )

    const transferHash = await ctx.funderWallet.writeContract({
      address: ctx.l1TokenAddress,
      abi: transferAbi,
      functionName: "transfer",
      args: [depositEOA, WRONG_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: transferHash })

    const balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(WRONG_AMOUNT)
    console.log(`   Deposit EOA balance: ${balance} (expected for paylink: ${DEPOSIT_AMOUNT})`)

    // POST /sweep should reject with 400
    const res = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sweepBody),
    })

    expect(res.status).toBe(400)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.error).toBe("deposit_mismatch")
    expect(data.actualBalance).toBe(WRONG_AMOUNT.toString())
    expect(data.expectedAmount).toBe(DEPOSIT_AMOUNT.toString())

    // Verify EOA balance unchanged (sweep didn't happen)
    const balanceAfter = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balanceAfter).toBe(WRONG_AMOUNT)

    console.log(`   Sweep rejected: ${data.message}`)
  }, 60_000)

  // ── Test 3: Client reclaim (wrong amount) ────────────────────────────────

  it("should allow client to reclaim wrong-amount deposit via L1 private key", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Client reclaim (wrong amount)")

    // Derive the L1 private key from the same Aztec secret key
    const mnemonic = deriveMnemonicFromSecretKey(USER_SECRET_KEY)
    const l1PrivateKey = deriveL1PrivateKey(mnemonic, DERIVATION_INDEX)
    const eoaWallet = createWalletClient({
      account: privateKeyToAccount(l1PrivateKey),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // Verify the derived wallet matches the deposit EOA
    expect(eoaWallet.account.address.toLowerCase()).toBe(depositEOA.toLowerCase())

    // EOA was funded with 1 ETH in test 1 (before setup) so it can pay for gas here

    // Transfer the wrong-amount tokens back to funder
    const funderAddress = ctx.funderWallet.account.address
    const txHash = await eoaWallet.writeContract({
      address: ctx.l1TokenAddress,
      abi: transferAbi,
      functionName: "transfer",
      args: [funderAddress, WRONG_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: txHash })

    // Verify EOA balance is now 0
    const balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(0n)

    console.log(`   Reclaimed ${WRONG_AMOUNT} tokens back to funder`)
    console.log(`   Deposit EOA balance: ${balance}`)
  }, 60_000)

  // ── Test 4: Wrong token → HTTP 400 ───────────────────────────────────────

  it("should reject sweep when wrong token is deposited", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Wrong token test")

    // Mint DEPOSIT_AMOUNT of the wrong token directly to deposit EOA
    const mintHash = await ctx.relayerWallet.writeContract({
      address: wrongTokenAddress,
      abi: mintAbi,
      functionName: "mint",
      args: [depositEOA, DEPOSIT_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: mintHash })

    // Verify wrong token balance
    const wrongBalance = (await ctx.publicClient.readContract({
      address: wrongTokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [depositEOA],
    })) as bigint
    expect(wrongBalance).toBe(DEPOSIT_AMOUNT)
    console.log(`   Wrong token balance in EOA: ${wrongBalance}`)

    // Expected token balance should be 0
    const correctBalance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(correctBalance).toBe(0n)
    console.log(`   Correct token balance in EOA: ${correctBalance}`)

    // POST /sweep should reject — expected token balance is 0
    const res = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sweepBody),
    })

    expect(res.status).toBe(400)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.error).toBe("deposit_mismatch")
    expect(data.actualBalance).toBe("0")
    expect(data.message).toContain("wrong token")

    // Verify wrong tokens still in EOA
    const wrongBalanceAfter = (await ctx.publicClient.readContract({
      address: wrongTokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [depositEOA],
    })) as bigint
    expect(wrongBalanceAfter).toBe(DEPOSIT_AMOUNT)

    console.log(`   Sweep rejected: ${data.message}`)
  }, 60_000)

  // ── Test 5: Client reclaim (wrong token) ─────────────────────────────────

  it("should allow client to reclaim wrong-token deposit via L1 private key", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Client reclaim (wrong token)")

    const mnemonic = deriveMnemonicFromSecretKey(USER_SECRET_KEY)
    const l1PrivateKey = deriveL1PrivateKey(mnemonic, DERIVATION_INDEX)
    const eoaWallet = createWalletClient({
      account: privateKeyToAccount(l1PrivateKey),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // Transfer the wrong tokens back to the relayer (who minted them)
    const relayerAddress = ctx.relayerWallet.account.address
    const txHash = await eoaWallet.writeContract({
      address: wrongTokenAddress,
      abi: transferAbi,
      functionName: "transfer",
      args: [relayerAddress, DEPOSIT_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: txHash })

    // Verify wrong token balance is now 0
    const wrongBalance = (await ctx.publicClient.readContract({
      address: wrongTokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [depositEOA],
    })) as bigint
    expect(wrongBalance).toBe(0n)

    console.log(`   Reclaimed ${DEPOSIT_AMOUNT} wrong tokens back to relayer`)
    console.log(`   Wrong token balance in EOA: ${wrongBalance}`)
  }, 60_000)

  // ── Test 6: Correct deposit → HTTP 200 ───────────────────────────────────

  it("should accept sweep when correct token and amount are deposited", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Correct deposit test")

    // Fund with the correct amount of the correct token
    const funderAddress = ctx.funderWallet.account.address
    await mintTestTokens(
      ctx.funderWallet,
      ctx.publicClient,
      ctx.l1TokenAddress,
      funderAddress,
      DEPOSIT_AMOUNT,
    )

    const transferHash = await ctx.funderWallet.writeContract({
      address: ctx.l1TokenAddress,
      abi: transferAbi,
      functionName: "transfer",
      args: [depositEOA, DEPOSIT_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: transferHash })

    const balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(DEPOSIT_AMOUNT)
    console.log(`   Deposit EOA balance: ${balance} (correct!)`)

    // POST /sweep should succeed
    const res = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sweepBody),
    })

    expect(res.status).toBe(200)
    const postData = (await res.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")

    const jobId = postData.jobId
    console.log(`   Job ID: ${jobId} — polling...`)

    const result = await pollJob(baseUrl, `sweep/${jobId}`, 300_000)
    console.log(`   Sweep result:`, result)

    expect((result.result as any).amount).toBe(DEPOSIT_AMOUNT.toString())

    // Verify deposit EOA balance is now 0
    const balanceAfter = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balanceAfter).toBe(0n)

    console.log(`   Sweep completed successfully`)
  }, 300_000)
})
