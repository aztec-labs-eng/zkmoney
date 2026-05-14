/**
 * Unit tests for L2Claimer retry + fee bump logic.
 *
 * Mocks the Aztec wallet, bridge contract, and message readiness to test
 * the fee escalation behavior without a running sandbox.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { GasFees } from "@aztec/stdlib/gas"

import { L2Claimer, type L2ClaimerConfig, type ClaimParams } from "../src/L2Claimer.js"
import { Network } from "@obsidion/sdk"
import { L1_CHAIN_ID } from "@obsidion/core/constants"

// ── Test Fixtures ──────────────────────────────────────────────────────────

const MOCK_ADDRESS = AztecAddress.fromBigInt(0x1234n)
const MOCK_PORTAL = "0x0000000000000000000000000000000000001234" as `0x${string}`
const MOCK_RECIPIENT_HASH = ("0x00" + "ab".repeat(31)) as `0x${string}`

function makeClaimParams(overrides?: Partial<ClaimParams>): ClaimParams {
  return {
    recipient: MOCK_ADDRESS,
    amount: 1000n,
    sharedSecret: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
    messageLeafIndex: 100n,
    recipientHash: MOCK_RECIPIENT_HASH,
    ...overrides,
  }
}

// ── Mock Helpers ───────────────────────────────────────────────────────────

/**
 * Creates a mock wallet with controllable getCurrentMinFees().
 * Returns the mock so tests can adjust fee values between attempts.
 */
function createMockWallet(minFees: GasFees = new GasFees(0, 0)) {
  return {
    node: {
      getCurrentMinFees: vi.fn().mockResolvedValue(minFees),
      getNodeInfo: vi.fn().mockResolvedValue({
        rollupVersion: 1,
        l1ContractAddresses: {},
      }),
    },
  }
}

function createMockAdminAccount() {
  return {
    getAddress: vi.fn().mockReturnValue(MOCK_ADDRESS),
  }
}

/**
 * Creates a mock bridge contract where `.methods.claim(...).send()`
 * behavior is controlled by the provided `sendFn`.
 *
 * The bridge surface is `claim(recipient, amount, shared_secret,
 * message_leaf_index)` — the stealth tag is recomputed internally.
 */
function createMockBridge(sendFn: (opts: any) => Promise<any>) {
  return {
    address: MOCK_ADDRESS,
    methods: {
      claim: vi.fn().mockReturnValue({
        send: sendFn,
      }),
    },
  }
}

const MOCK_CONFIG: L2ClaimerConfig = {
  bridgeAddress: MOCK_ADDRESS,
  bridgeArtifact: {} as any,
  tokenAddress: MOCK_ADDRESS,
  portalAddress: MOCK_PORTAL,
  l1ChainId: BigInt(L1_CHAIN_ID.LOCAL),
  timeoutSeconds: 10,
  network: Network.TESTNET,
}

// ── Tests ──────────────────────────────────────────────────────────────────

// SKIP: these tests target the pre-Phase-4 direct-call claim path with
// per-attempt fee escalation. Phase 4 swapped `bridge.methods.claim(...).send`
// for `submit()` from `@oxide/oxide-client/l2_operations.js`, which doesn't
// expose per-attempt gas settings. The retry-on-NullifierConflictError /
// ClaimTimeoutError loop is preserved in L2Claimer, but the assertions here
// (fee floor application, exponential escalation) no longer apply.
// TODO(phase4-followup): rewrite with `vi.mock("@oxide/oxide-client/l2_operations.js")`
// to verify the retry/error-classification behavior on the new code path.
describe.skip("L2Claimer retry + fee bump", () => {
  let mockWallet: ReturnType<typeof createMockWallet>
  let mockAdmin: ReturnType<typeof createMockAdminAccount>

  beforeEach(() => {
    mockWallet = createMockWallet(new GasFees(0, 0))
    mockAdmin = createMockAdminAccount()
  })

  /**
   * Helper: creates an L2Claimer and stubs out waitForMessageConsumable + getBridgeContract.
   */
  function createClaimer(sendFn: (opts: any) => Promise<any>): L2Claimer {
    // Phase 4: L2Claimer now takes an ITEESigner. These tests pre-empt the
    // submit() call path via `bridgeContract` injection (see below), so a
    // minimal-surface stub is enough to satisfy the type.
    const mockSigner = {} as any
    const claimer = new L2Claimer(
      mockWallet as any,
      mockAdmin as any,
      mockSigner,
      MOCK_CONFIG,
    )

    // Stub waitForMessageConsumable to resolve immediately
    vi.spyOn(claimer, "waitForMessageConsumable").mockResolvedValue()

    // Stub getBridgeContract to return our mock
    const mockBridge = createMockBridge(sendFn)
    ;(claimer as any).bridgeContract = mockBridge

    return claimer
  }

  it("succeeds on first attempt with fee floor applied", async () => {
    const sendSpy = vi.fn().mockResolvedValue({
      receipt: { txHash: { toString: () => "0xabc" } },
    })

    const claimer = createClaimer(sendSpy)
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xabc")
    expect(sendSpy).toHaveBeenCalledTimes(1)

    // Verify fee floor was applied (minFees was 0, floor is 1)
    const sendOpts = sendSpy.mock.calls[0][0]
    const gasSettings = sendOpts.fee.gasSettings
    expect(gasSettings.maxFeesPerGas.feePerDaGas).toBeGreaterThanOrEqual(1n)
    expect(gasSettings.maxFeesPerGas.feePerL2Gas).toBeGreaterThanOrEqual(1n)
  })

  it("retries with 2x fee on nullifier conflict", async () => {
    let attempt = 0
    const sendSpy = vi.fn().mockImplementation(async () => {
      attempt++
      if (attempt === 1) {
        throw new Error(
          "Nullifier conflict with existing tx 0xdead. Minimum required fee: 1, got: 0",
        )
      }
      return { receipt: { txHash: { toString: () => "0xsuccess" } } }
    })

    const claimer = createClaimer(sendSpy)
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xsuccess")
    expect(sendSpy).toHaveBeenCalledTimes(2)

    // First attempt: 1x fee (floor=1)
    const opts1 = sendSpy.mock.calls[0][0]
    expect(opts1.fee.gasSettings.maxFeesPerGas.feePerDaGas).toBe(1n)
    expect(opts1.fee.gasSettings.maxFeesPerGas.feePerL2Gas).toBe(1n)

    // Second attempt: 2x fee
    const opts2 = sendSpy.mock.calls[1][0]
    expect(opts2.fee.gasSettings.maxFeesPerGas.feePerDaGas).toBe(2n)
    expect(opts2.fee.gasSettings.maxFeesPerGas.feePerL2Gas).toBe(2n)
  })

  it("escalates fees across all 3 attempts before failing", async () => {
    const sendSpy = vi.fn().mockRejectedValue(new Error("Nullifier conflict with existing tx"))

    const claimer = createClaimer(sendSpy)

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow("Nullifier conflict")
    expect(sendSpy).toHaveBeenCalledTimes(3)

    // Verify fee escalation: 1x, 2x, 4x
    const fees = sendSpy.mock.calls.map(
      (call: any) => call[0].fee.gasSettings.maxFeesPerGas.feePerL2Gas,
    )
    expect(fees).toEqual([1n, 2n, 4n])
  })

  it("retries on timeout errors", async () => {
    let attempt = 0
    const sendSpy = vi.fn().mockImplementation(async () => {
      attempt++
      if (attempt <= 2) {
        throw new Error("claim attempt 1 timed out after 300000ms")
      }
      return { receipt: { txHash: { toString: () => "0xfinal" } } }
    })

    const claimer = createClaimer(sendSpy)
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xfinal")
    expect(sendSpy).toHaveBeenCalledTimes(3)
  })

  it("does not retry on non-retryable errors", async () => {
    const sendSpy = vi.fn().mockRejectedValue(new Error("No non-nullified L1 to L2 message"))

    const claimer = createClaimer(sendSpy)

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow(
      "No non-nullified L1 to L2 message",
    )
    // Should NOT retry — this is a different error
    expect(sendSpy).toHaveBeenCalledTimes(1)
  })

  it("applies fee floor when node returns non-zero min fees", async () => {
    // Node returns min fee of 5 per gas
    mockWallet.node.getCurrentMinFees.mockResolvedValue(new GasFees(5, 5))

    let attempt = 0
    const sendSpy = vi.fn().mockImplementation(async () => {
      attempt++
      if (attempt === 1) {
        throw new Error("Nullifier conflict with existing tx")
      }
      return { receipt: { txHash: { toString: () => "0xok" } } }
    })

    const claimer = createClaimer(sendSpy)
    await claimer.claimPrivate(makeClaimParams())

    // First attempt: max(5, 1) * 1 = 5
    const opts1 = sendSpy.mock.calls[0][0]
    expect(opts1.fee.gasSettings.maxFeesPerGas.feePerDaGas).toBe(5n)

    // Second attempt: max(5, 1) * 2 = 10
    const opts2 = sendSpy.mock.calls[1][0]
    expect(opts2.fee.gasSettings.maxFeesPerGas.feePerDaGas).toBe(10n)
  })

  it("calls bridge.claim (not claim_private) with the 4-arg surface", async () => {
    const sendSpy = vi.fn().mockResolvedValue({
      receipt: { txHash: { toString: () => "0xargs" } },
    })

    const claimer = createClaimer(sendSpy)
    await claimer.claimPrivate(makeClaimParams())

    const bridgeContract = (claimer as any).bridgeContract
    expect(bridgeContract.methods.claim).toHaveBeenCalledTimes(1)
    // `claim` is exactly 4 args: (recipient, amount, sharedSecret, leafIndex).
    // `stealthTag` and `nonce` are not plumbed through.
    const args = bridgeContract.methods.claim.mock.calls[0]
    expect(args).toHaveLength(4)
    expect(args[0]).toBe(MOCK_ADDRESS) // recipient
    expect(args[1]).toBe(1000n) // amount
    // Shared secret is converted to an Fr via fromBufferReduce; just check it's an object.
    expect(args[2]).toBeDefined()
    // leafIndex wrapped in Fr.
    expect(args[3]).toBeDefined()
  })

  it("ClaimParams type does not carry dropped stealthTag / nonce fields", () => {
    // Type-narrowing test: the shape MUST NOT include these fields. If a
    // future change re-adds either to the interface, this file fails to
    // compile. The runtime assertion below is a guardrail.
    const params = makeClaimParams()
    expect("stealthTag" in params).toBe(false)
    expect("nonce" in params).toBe(false)
  })

  it("passes through feePaymentMethod when provided", async () => {
    const mockFeeMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }

    const sendSpy = vi.fn().mockResolvedValue({
      receipt: { txHash: { toString: () => "0xwithfee" } },
    })

    const claimer = createClaimer(sendSpy)
    await claimer.claimPrivate(makeClaimParams(), mockFeeMethod as any)

    const sendOpts = sendSpy.mock.calls[0][0]
    expect(sendOpts.fee.paymentMethod).toBe(mockFeeMethod)
    expect(sendOpts.fee.gasSettings).toBeDefined()
  })
})
