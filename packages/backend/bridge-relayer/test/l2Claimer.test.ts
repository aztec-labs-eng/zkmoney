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
import { Network, PasswordFPCPaymentMethod } from "@obsidion/sdk"

// ── Test Fixtures ──────────────────────────────────────────────────────────

const MOCK_ADDRESS = AztecAddress.fromBigInt(0x1234n)
const MOCK_RECIPIENT_HASH = ("0x00" + "ab".repeat(31)) as `0x${string}`

function makeClaimParams(overrides?: Partial<ClaimParams>): ClaimParams {
  return {
    recipient: MOCK_ADDRESS,
    amount: 1000n,
    sharedSecret: "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
    stealthTag: "0x67890abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890",
    nonce: 0n,
    messageLeafIndex: 100n,
    messageHash: ("0x00" + "cd".repeat(31)) as `0x${string}`,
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
 * Creates a mock bridge contract where `.methods.claim_private(...).send()`
 * behavior is controlled by the provided `sendFn`.
 */
function createMockBridge(sendFn: (opts: any) => Promise<any>) {
  return {
    address: MOCK_ADDRESS,
    methods: {
      claim_private: vi.fn().mockReturnValue({
        send: sendFn,
      }),
    },
  }
}

const MOCK_CONFIG: L2ClaimerConfig = {
  bridgeAddress: MOCK_ADDRESS,
  bridgeArtifact: {} as any,
  tokenAddress: MOCK_ADDRESS,
  timeoutSeconds: 10,
  network: Network.TESTNET,
  // testnet+ pays via the PasswordFPC; L2Claimer rebuilds the method per attempt from this source.
  passwordFpc: { address: MOCK_ADDRESS, password: "test-password" },
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("L2Claimer retry + fee bump", () => {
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
    const claimer = new L2Claimer(mockWallet as any, mockAdmin as any, MOCK_CONFIG)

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
        throw new Error("claim_private attempt 1 timed out after 300000ms")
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

  it("pays via the PasswordFPC on testnet+ (ignoring any passed sponsored method)", async () => {
    // On testnet+ the claimer is authoritative: it builds a PasswordFPCPaymentMethod from its
    // config per attempt and must NOT use a passed-in method (which would be the drainable sponsor).
    const passedMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }

    const sendSpy = vi.fn().mockResolvedValue({
      receipt: { txHash: { toString: () => "0xwithfee" } },
    })

    const claimer = createClaimer(sendSpy)
    await claimer.claimPrivate(makeClaimParams(), passedMethod as any)

    const sendOpts = sendSpy.mock.calls[0][0]
    expect(sendOpts.fee.paymentMethod).toBeInstanceOf(PasswordFPCPaymentMethod)
    expect(sendOpts.fee.paymentMethod).not.toBe(passedMethod)
    expect(sendOpts.fee.gasSettings).toBeDefined()
  })

  it("fails closed on testnet+ when the PasswordFPC source is missing", async () => {
    const sendSpy = vi.fn().mockResolvedValue({
      receipt: { txHash: { toString: () => "0xnever" } },
    })
    // Construct a claimer whose config has no passwordFpc on a testnet network.
    const claimer = new L2Claimer(mockWallet as any, mockAdmin as any, {
      ...MOCK_CONFIG,
      passwordFpc: undefined,
    })
    vi.spyOn(claimer, "waitForMessageConsumable").mockResolvedValue()
    ;(claimer as any).bridgeContract = createMockBridge(sendSpy)

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow(
      /PasswordFPC not configured/,
    )
    expect(sendSpy).not.toHaveBeenCalled()
  })

  it("uses the passed sponsored method on sandbox (default-sponsor path unchanged)", async () => {
    const sponsoredMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }
    const sendSpy = vi.fn().mockResolvedValue({
      receipt: { txHash: { toString: () => "0xsandbox" } },
    })
    const claimer = new L2Claimer(mockWallet as any, mockAdmin as any, {
      ...MOCK_CONFIG,
      network: Network.SANDBOX,
      passwordFpc: undefined,
    })
    vi.spyOn(claimer, "waitForMessageConsumable").mockResolvedValue()
    ;(claimer as any).bridgeContract = createMockBridge(sendSpy)

    await claimer.claimPrivate(makeClaimParams(), sponsoredMethod as any)

    const sendOpts = sendSpy.mock.calls[0][0]
    expect(sendOpts.fee.paymentMethod).toBe(sponsoredMethod)
  })
})
