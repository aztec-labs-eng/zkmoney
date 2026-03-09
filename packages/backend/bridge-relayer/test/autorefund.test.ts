/**
 * Auto-Refund Integration Test
 *
 * Tests the L2Refunder + RefundScheduler flow for expired paylinks.
 * Creates a paylink with PAST timestamps, sweeps funds into it, then
 * triggers the RefundScheduler to detect the expired paylink and refund
 * the deposit back to L1.
 *
 * Flow:
 *   beforeAll  – deploy L1+L2 infra, create expired paylink, start HTTP server
 *   test 1     – POST /setup  (register deposit EOA)
 *   test 2     – Fund deposit EOA (mint + transfer L1 tokens)
 *   test 3     – POST /sweep with past timestamps
 *   test 4     – GET /paylinks (verify tracked as "active")
 *   test 5     – Refund expired paylink (tick scheduler, verify L1 balance)
 *   afterAll   – stop scheduler, close HTTP server
 *
 * Prerequisites:
 *   aztec start --local-network
 */

//  TODO: deprecated until procos updates to the paylink

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import type { Server } from "http"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { getContractInstanceFromInstantiationParams } from "@aztec/aztec.js/contracts"
import { deriveKeys } from "@aztec/aztec.js/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { poseidon2Hash } from "@zkpassport/poseidon2"

import { mintTestTokens } from "@obsidion/l1-bridge"
import { PaylinkService, EmailRegistryService, DEFAULT_CONTRACTS } from "@obsidion/sdk"
import { createJwtPayload, setupJwtMocking } from "../../../aztec-contracts/test/utils/email.js"

import { createApp } from "../app.js"
import { L2toL1Refunder } from "../src/L2toL1Refunder.js"
import { RefundScheduler } from "../src/RefundScheduler.js"
import { relayerState } from "../src/RelayerState.js"

import {
  setupBridgeTestInfra,
  type BridgeTestContext,
  DEPOSIT_AMOUNT,
  L1_CHAIN_ID,
  balanceOfAbi,
} from "./helpers/bridgeTestHarness.js"

// ── Polling helper ────────────────────────────────────────────────────────────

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

// ── Test suite ────────────────────────────────────────────────────────────────

describe("E2E: Auto-refund of expired L1 paylinks", () => {
  let ctx: BridgeTestContext

  // Refund-specific state
  let emailRegistryAddress: AztecAddress
  let paylinkAddress: AztecAddress
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr
  let restoreJwtFetch: (() => void) | undefined

  // Paylink args — uses PAST timestamps
  let paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
  }

  // Sender hash for refund verification
  let senderHash: string

  // Test user EOA
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0
  let depositEOA: `0x${string}`

  // HTTP server
  let server: Server
  let baseUrl: string

  // Refund system
  let refundScheduler: RefundScheduler

  afterAll(async () => {
    if (restoreJwtFetch) restoreJwtFetch()
    if (refundScheduler) refundScheduler.stop()
    await new Promise<void>((resolve, reject) => {
      if (!server) return resolve()
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  beforeAll(async () => {
    ctx = await setupBridgeTestInfra()
    if (!ctx.infraAvailable) return

    // ── JWT mocking + email registry ──────────────────────────────────────────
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

    const dummyPayload = createJwtPayload("refund-test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(dummyPayload)
    restoreJwtFetch = mockSetup.restoreFetch

    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
      sendOptions: {
        from: ctx.adminAccount.getAddress(),
        fee: { paymentMethod: ctx.sponsoredFeePaymentMethod },
      },
    })
    emailRegistryAddress = emailRegistry.address

    // ── Paylink setup with PAST timestamps ────────────────────────────────────
    const paylinkService = new PaylinkService(
      ctx.obsidionWallet,
      ctx.adminAccount,
      ctx.tokenService,
      ctx.contractService,
      emailRegistryAddress,
    )

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, {
      email: "refund-test@obsidion.xyz",
    })

    // PAST timestamps — paylink is already expired
    const now = Math.floor(Date.now() / 1000)
    paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: ctx.l2TokenAddress,
      from_claimable: BigInt(now - 7200), // 2h ago
      until_claimable: BigInt(now - 3600), // 1h ago
      registry_address: emailRegistryAddress,
    }

    // Compute senderHash = poseidon2Hash([BigInt(funderWallet.address)])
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

    // ── Compute deposit EOA ───────────────────────────────────────────────────
    depositEOA = ctx.bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    // ── Create L2 Refunder + RefundScheduler ──────────────────────────────────
    const l2toL1Refunder = new L2toL1Refunder(
      ctx.obsidionWallet,
      ctx.adminAccount,
      ctx.contractService,
      {
        tokenAddress: ctx.l2TokenAddress,
        bridgeAddress: ctx.l2BridgeAddress,
      },
      ctx.sponsoredFeePaymentMethod,
    )

    // Very long interval so no automatic ticks fire
    refundScheduler = new RefundScheduler(l2toL1Refunder, ctx.bridgeService, {
      checkIntervalMs: 999_999_999,
    })

    // ── Start Express server on a random port ─────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STARTING HTTP SERVER")
    console.log("=".repeat(60))

    const app = createApp(ctx.bridgeService, undefined, undefined, refundScheduler)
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

  // ── Test 1: POST /setup ─────────────────────────────────────────────────────

  it("should setup deposit EOA via POST /setup", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n POST /setup")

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

  // ── Test 2: Fund deposit EOA ────────────────────────────────────────────────

  it("should fund deposit EOA with L1 tokens", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Fund deposit EOA")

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
      abi: [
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
      ] as const,
      functionName: "transfer",
      args: [depositEOA, DEPOSIT_AMOUNT],
    })
    await ctx.publicClient.waitForTransactionReceipt({ hash: transferHash })

    const balance = await ctx.bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(DEPOSIT_AMOUNT)

    console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to deposit EOA`)
  }, 60_000)

  // ── Test 3: POST /sweep with expired timestamps ─────────────────────────────

  it("should sweep funds into expired paylink via POST /sweep", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n POST /sweep (expired paylink)")

    const body = {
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

    const postRes = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })

    expect(postRes.status).toBe(200)
    const postData = (await postRes.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")

    const jobId = postData.jobId
    console.log(`   Job ID: ${jobId} — polling...`)

    const result = await pollJob(baseUrl, `sweep/${jobId}`, 300_000)
    console.log(`   Sweep result:`, result)

    expect((result.result as any).amount).toBe(DEPOSIT_AMOUNT.toString())

    // Verify L2 paylink balance
    const l2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(l2Balance).toBe(DEPOSIT_AMOUNT)
    console.log(`   L2 paylink balance: ${l2Balance}`)
  }, 300_000)

  // ── Test 4: GET /paylinks ───────────────────────────────────────────────────

  it("should track paylink with status 'active'", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n GET /paylinks")

    const res = await fetch(`${baseUrl}/paylinks`)
    expect(res.status).toBe(200)
    const paylinks = (await res.json()) as any[]
    expect(paylinks.length).toBeGreaterThanOrEqual(1)

    const tracked = paylinks.find((p: any) => p.paylinkAddress === paylinkAddress.toString())
    expect(tracked).toBeDefined()
    expect(tracked.status).toBe("active")
    expect(tracked.l1SenderAddress).toBe(ctx.funderWallet.account.address)

    console.log(`   Found tracked paylink: ${tracked.paylinkAddress}`)
    console.log(`   Status: ${tracked.status}`)

    // Sweep handler uses PORTAL_ADDRESS from env, which may be unset or wrong in tests.
    // Always set portal/l1ChainId from ctx so the paylink record matches the bridge
    // deployed in this run (required for refund_deposit's config.portal.eq(expected_portal)).
    relayerState.updatePaylink(tracked.paylinkAddress, {
      portalAddress: ctx.portalAddress,
      l1ChainId: String(L1_CHAIN_ID),
    })
    console.log(`   Set portalAddress and l1ChainId on paylink record for refund`)
  })

  // ── Test 5: Refund expired paylink ──────────────────────────────────────────

  it("should refund expired paylink back to L1", async () => {
    if (!ctx.infraAvailable) return

    console.log("\n Refund expired paylink")

    // Record L1 funder balance before refund
    const l1BalanceBefore = (await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })) as bigint
    console.log(`   L1 funder balance before: ${l1BalanceBefore / 10n ** 18n} tokens`)

    // Trigger the refund scheduler manually
    console.log("   Triggering refund scheduler tick...")
    await (refundScheduler as any).tick()
    console.log("   Tick complete")

    // Verify paylink status is "refunded"
    const res = await fetch(`${baseUrl}/paylinks/${paylinkAddress.toString()}`)
    expect(res.status).toBe(200)
    const record = (await res.json()) as any
    expect(record.status).toBe("refunded")
    console.log(`   Paylink status: ${record.status}`)

    // Verify L2 paylink balance is 0
    const l2Balance = await ctx.l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(l2Balance).toBe(0n)
    console.log(`   L2 paylink balance: ${l2Balance}`)

    // Verify L1 funder balance increased by DEPOSIT_AMOUNT
    const l1BalanceAfter = (await ctx.publicClient.readContract({
      address: ctx.l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [ctx.funderWallet.account.address],
    })) as bigint
    expect(l1BalanceAfter).toBe(l1BalanceBefore + DEPOSIT_AMOUNT)
    console.log(
      `   L1 funder balance after: ${l1BalanceAfter / 10n ** 18n} tokens (+${
        DEPOSIT_AMOUNT / 10n ** 18n
      })`,
    )
  }, 300_000)
})
