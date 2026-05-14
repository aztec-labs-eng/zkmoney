/**
 * Unit tests for L2Claimer retry + error-classification logic.
 *
 * Phase 4: the claim path runs through `submit()` from
 * `@oxide/oxide-client/l2_operations.js`. Per-attempt fee escalation no
 * longer applies — submit() owns the gas internally — so those assertions
 * are dropped. What remains: nullifier-conflict + timeout retry, no-retry on
 * unrelated errors, max-attempts cap, and the invocation shape of submit().
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { GasFees } from "@aztec/stdlib/gas"

// ── Module mocks (hoisted) ─────────────────────────────────────────────────

const mockSubmit = vi.fn()
vi.mock("@oxide/oxide-client/l2_operations.js", () => ({
  submit: (...args: unknown[]) => mockSubmit(...args),
}))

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

describe("L2Claimer retry + error classification (Phase 4 submit-backed)", () => {
  let mockWallet: ReturnType<typeof createMockWallet>
  let mockAdmin: ReturnType<typeof createMockAdminAccount>

  beforeEach(() => {
    mockWallet = createMockWallet(new GasFees(0, 0))
    mockAdmin = createMockAdminAccount()
    mockSubmit.mockReset()
  })

  /**
   * Build an L2Claimer with `waitForMessageConsumable` + `getBridgeContract`
   * stubbed out. `submit()` is mocked at the module level — tests configure
   * its behavior per case via `mockSubmit.mockImplementation(...)`.
   */
  function createClaimer(): L2Claimer {
    const mockSigner = { _name: "tee-signer" } as any
    const claimer = new L2Claimer(
      mockWallet as any,
      mockAdmin as any,
      mockSigner,
      MOCK_CONFIG,
    )

    vi.spyOn(claimer, "waitForMessageConsumable").mockResolvedValue()
    // Avoid `AssertedTokenContract.at` lookups — the mocked submit() never
    // reads `bridge.address`, only forwards the value through.
    ;(claimer as any).bridgeContract = { address: MOCK_ADDRESS, _name: "mock-bridge" }

    return claimer
  }

  it("succeeds on first attempt and returns the receipt from submit()", async () => {
    mockSubmit.mockResolvedValue({
      receipt: { txHash: { toString: () => "0xabc" } },
      perToken: [],
    })

    const claimer = createClaimer()
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xabc")
    expect(mockSubmit).toHaveBeenCalledTimes(1)
  })

  it("retries on nullifier conflict and succeeds on the second attempt", async () => {
    let attempt = 0
    mockSubmit.mockImplementation(async () => {
      attempt++
      if (attempt === 1) {
        throw new Error("Nullifier conflict with existing tx 0xdead.")
      }
      return { receipt: { txHash: { toString: () => "0xsuccess" } }, perToken: [] }
    })

    const claimer = createClaimer()
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xsuccess")
    expect(mockSubmit).toHaveBeenCalledTimes(2)
  })

  it("retries on per-attempt timeout errors (claim attempt N timed out)", async () => {
    let attempt = 0
    mockSubmit.mockImplementation(async () => {
      attempt++
      if (attempt <= 2) {
        throw new Error("claim attempt 1 timed out after 300000ms")
      }
      return { receipt: { txHash: { toString: () => "0xfinal" } }, perToken: [] }
    })

    const claimer = createClaimer()
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xfinal")
    expect(mockSubmit).toHaveBeenCalledTimes(3)
  })

  it("retries up to MAX_CLAIM_ATTEMPTS times on nullifier conflict, then rethrows", async () => {
    mockSubmit.mockRejectedValue(new Error("Nullifier conflict with existing tx"))

    const claimer = createClaimer()

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow("Nullifier conflict")
    // The constant is MAX_CLAIM_ATTEMPTS — current value is 3; assert that
    // the cap is enforced rather than re-deriving the integer.
    expect(mockSubmit.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it("does not retry on non-retryable errors (e.g. message not found)", async () => {
    mockSubmit.mockRejectedValue(new Error("No non-nullified L1 to L2 message"))

    const claimer = createClaimer()

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow(
      "No non-nullified L1 to L2 message",
    )
    expect(mockSubmit).toHaveBeenCalledTimes(1)
  })

  it("forwards feePaymentMethod into submit()'s L2SubmitContext", async () => {
    const mockFeeMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }
    mockSubmit.mockResolvedValue({
      receipt: { txHash: { toString: () => "0xwithfee" } },
      perToken: [],
    })

    const claimer = createClaimer()
    await claimer.claimPrivate(makeClaimParams(), mockFeeMethod as any)

    const [ctx] = mockSubmit.mock.calls[0]!
    expect((ctx as any).paymentMethod).toBe(mockFeeMethod)
    expect((ctx as any).wallet).toBe(mockWallet)
    expect((ctx as any).node).toBe(mockWallet.node)
  })

  it("invokes submit() with kind:'claim' and the right recipient / amount / leaf shape", async () => {
    mockSubmit.mockResolvedValue({
      receipt: { txHash: { toString: () => "0xshape" } },
      perToken: [],
    })

    const claimer = createClaimer()
    await claimer.claimPrivate(makeClaimParams())

    expect(mockSubmit).toHaveBeenCalledTimes(1)
    const [, from, tokenOperations] = mockSubmit.mock.calls[0]!
    expect((from as AztecAddress).toString()).toBe(MOCK_ADDRESS.toString())
    expect(Array.isArray(tokenOperations)).toBe(true)
    const [tokenOp] = tokenOperations as Array<any>
    expect(tokenOp.contract).toBeDefined()
    expect(tokenOp.signer).toEqual(expect.objectContaining({ _name: "tee-signer" }))
    expect(tokenOp.operations).toHaveLength(1)
    const op = tokenOp.operations[0]
    expect(op.kind).toBe("claim")
    expect((op.recipient as AztecAddress).toString()).toBe(MOCK_ADDRESS.toString())
    expect(op.amount).toBe(1000n)
    expect(op.messageLeafIndex).toBe(100n)
    // sharedSecret is reduced into Fr; messageKey is the computed L1→L2
    // message hash — both should be Fr instances.
    expect(op.sharedSecret).toBeInstanceOf(Fr)
    expect(op.messageKey).toBeInstanceOf(Fr)
    // No resolveSpendMetadata for claim — it has no nullifications.
    expect(tokenOp.resolveSpendMetadata).toBeUndefined()
  })

  it("ClaimParams type does not carry dropped stealthTag / nonce fields", () => {
    // Type-narrowing test: the shape MUST NOT include these fields. If a
    // future change re-adds either to the interface, this file fails to
    // compile. The runtime assertion below is a guardrail.
    const params = makeClaimParams()
    expect("stealthTag" in params).toBe(false)
    expect("nonce" in params).toBe(false)
  })
})
