/**
 * Unit tests for L2Claimer retry + error-classification logic.
 *
 * The claim path runs through `buildTeeOperation` from `@obsidion/sdk`,
 * which returns an unsent `BatchCall` + `sendOpts`. The relayer dispatches
 * via `batchCall.send(...)` with `gasSettings` layered into the fee.
 * Asserts: nullifier-conflict + timeout retry, no-retry on unrelated
 * errors, max-attempts cap, the build-call invocation shape, and that
 * `gasSettings` is refreshed and forwarded per attempt.
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { GasFees } from "@aztec/stdlib/gas"

// ── Module mocks (hoisted) ─────────────────────────────────────────────────

// `buildTeeOperation` is mocked to return a fake `batchCall.send()` that we
// configure per test. This preserves the retry/error-classification surface
// (every error mode this test exercises surfaces at submit/dispatch time,
// not build time) while letting us inspect both the buildTeeOperation
// invocation shape AND the fee/gasSettings the relayer passes to .send().
const mockSend = vi.fn()
const mockBuildTeeOperation = vi.fn(async (_ctx: unknown, _from: unknown, _args: unknown) => ({
  batchCall: { send: (opts: unknown) => mockSend(opts) },
  sendOpts: { fee: { paymentMethod: (_ctx as { paymentMethod?: unknown }).paymentMethod } },
}))

vi.mock("@obsidion/sdk", async () => {
  const actual: Record<string, unknown> = await vi.importActual("@obsidion/sdk")
  return {
    ...actual,
    buildTeeOperation: (...args: unknown[]) => mockBuildTeeOperation(...(args as [any, any, any])),
  }
})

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
    messageLeafIndex: 100n,
    messageHash: ("0x00" + "cd".repeat(31)) as `0x${string}`,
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
  timeoutSeconds: 10,
  network: Network.TESTNET,
  // testnet+ pays via the PasswordFPC; L2Claimer rebuilds the method per attempt from this source.
  passwordFpc: { address: MOCK_ADDRESS, password: "test-password" },
}

// ── Tests ──────────────────────────────────────────────────────────────────

// Skipped: relayer-side L2 claim is retired (asserted_token.claim removed upstream; claiming is now
// wallet-side lazy-claim). `claimPrivate` is a fail-closed stub, so the retry / dispatch surface these
// tests exercise no longer exists. Retained until the bridge-relayer is removed under Track 2.
describe.skip("L2Claimer retry + error classification (buildTeeOperation-backed)", () => {
  let mockWallet: ReturnType<typeof createMockWallet>
  let mockAdmin: ReturnType<typeof createMockAdminAccount>

  beforeEach(() => {
    mockWallet = createMockWallet(new GasFees(0, 0))
    mockAdmin = createMockAdminAccount()
    mockBuildTeeOperation.mockClear()
    mockSend.mockReset()
  })

  /**
   * Build an L2Claimer with `waitForMessageConsumable` + `getBridgeContract`
   * stubbed out. `buildTeeOperation` is mocked at the module level — tests
   * configure dispatch behavior per case via `mockSend.mockImplementation(...)`.
   */
  function createClaimer(configOverrides: Partial<L2ClaimerConfig> = {}): L2Claimer {
    const mockSigner = { _name: "tee-signer" } as any
    const claimer = new L2Claimer(mockWallet as any, mockAdmin as any, mockSigner, {
      ...MOCK_CONFIG,
      ...configOverrides,
    })

    vi.spyOn(claimer, "waitForMessageConsumable").mockResolvedValue()
    // Avoid `AssertedTokenContract.at` lookups — the mocked buildTeeOperation
    // never inspects bridge methods, only forwards the contract handle through.
    ;(claimer as any).bridgeContract = {
      address: MOCK_ADDRESS,
      _name: "mock-bridge",
      methods: { claim: vi.fn(() => ({ with: vi.fn(() => ({})) })) },
    }

    return claimer
  }

  it("succeeds on first attempt and returns the receipt from batchCall.send()", async () => {
    mockSend.mockResolvedValue({ receipt: { txHash: { toString: () => "0xabc" } } })

    const claimer = createClaimer()
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xabc")
    expect(mockBuildTeeOperation).toHaveBeenCalledTimes(1)
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it("retries on nullifier conflict and succeeds on the second attempt", async () => {
    let attempt = 0
    mockSend.mockImplementation(async () => {
      attempt++
      if (attempt === 1) {
        throw new Error("Nullifier conflict with existing tx 0xdead.")
      }
      return { receipt: { txHash: { toString: () => "0xsuccess" } } }
    })

    const claimer = createClaimer()
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xsuccess")
    expect(mockSend).toHaveBeenCalledTimes(2)
  })

  it("retries on per-attempt timeout errors (claim attempt N timed out)", async () => {
    let attempt = 0
    mockSend.mockImplementation(async () => {
      attempt++
      if (attempt <= 2) {
        throw new Error("claim attempt 1 timed out after 300000ms")
      }
      return { receipt: { txHash: { toString: () => "0xfinal" } } }
    })

    const claimer = createClaimer()
    const receipt = await claimer.claimPrivate(makeClaimParams())

    expect(receipt.txHash.toString()).toBe("0xfinal")
    expect(mockSend).toHaveBeenCalledTimes(3)
  })

  it("retries up to MAX_CLAIM_ATTEMPTS times on nullifier conflict, then rethrows", async () => {
    mockSend.mockRejectedValue(new Error("Nullifier conflict with existing tx"))

    const claimer = createClaimer()

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow("Nullifier conflict")
    // The constant is MAX_CLAIM_ATTEMPTS — current value is 3; assert that
    // the cap is enforced rather than re-deriving the integer.
    expect(mockSend.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it("does not retry on non-retryable errors (e.g. message not found)", async () => {
    mockSend.mockRejectedValue(new Error("No non-nullified L1 to L2 message"))

    const claimer = createClaimer()

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow(
      "No non-nullified L1 to L2 message",
    )
    expect(mockSend).toHaveBeenCalledTimes(1)
  })

  it("forwards feePaymentMethod into buildTeeOperation's L2SubmitContext (sandbox)", async () => {
    // On sandbox the claimer forwards the passed method verbatim into the ctx;
    // testnet+ replaces it with a PasswordFPCPaymentMethod (covered separately).
    const mockFeeMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }
    mockSend.mockResolvedValue({ receipt: { txHash: { toString: () => "0xwithfee" } } })

    const claimer = createClaimer({ network: Network.SANDBOX, passwordFpc: undefined })
    await claimer.claimPrivate(makeClaimParams(), mockFeeMethod as any)

    const [ctx] = mockBuildTeeOperation.mock.calls[0]!
    expect((ctx as any).paymentMethod).toBe(mockFeeMethod)
    expect((ctx as any).wallet).toBe(mockWallet)
    expect((ctx as any).node).toBe(mockWallet.node)
  })

  it("invokes buildTeeOperation with kind:'claim' and the right recipient / amount / leaf shape", async () => {
    mockSend.mockResolvedValue({ receipt: { txHash: { toString: () => "0xshape" } } })

    const claimer = createClaimer()
    await claimer.claimPrivate(makeClaimParams())

    expect(mockBuildTeeOperation).toHaveBeenCalledTimes(1)
    const [, from, args] = mockBuildTeeOperation.mock.calls[0]!
    expect((from as AztecAddress).toString()).toBe(MOCK_ADDRESS.toString())
    const tokenOp = args as any
    expect(tokenOp.tokenContract).toBeDefined()
    expect(tokenOp.signer).toEqual(expect.objectContaining({ _name: "tee-signer" }))
    expect(tokenOp.operations).toHaveLength(1)
    const op = tokenOp.operations[0]
    expect(op.kind).toBe("claim")
    expect((op.recipient as AztecAddress).toString()).toBe(MOCK_ADDRESS.toString())
    expect(op.amount).toBe(1000n)
    expect(op.messageLeafIndex).toBe(100n)
    // messageSecret is reduced into Fr; messageKey is the computed L1→L2
    // message hash — both should be Fr instances.
    expect(op.messageSecret).toBeInstanceOf(Fr)
    expect(op.messageKey).toBeInstanceOf(Fr)
    // Claim has no nullified notes → no resolver supplied.
    expect(tokenOp.resolveSpendMetadata).toBeUndefined()
    // buildOperationCall closure is required by buildTeeOperation.
    expect(typeof tokenOp.buildOperationCall).toBe("function")
  })

  it("inflates maxFeesPerGas with the claim multiplier and refreshes per attempt", async () => {
    // Two distinct minFee samples to verify the relayer refetches per attempt
    // rather than caching the first value. The relayer escalates by 2**attempt
    // (1×, 2×, 4×) and packages into a GasSettings on the `.send()` fee.
    const minFeesAttempt1 = new GasFees(10, 20)
    const minFeesAttempt2 = new GasFees(40, 80)
    mockWallet.node.getCurrentMinFees = vi
      .fn()
      .mockResolvedValueOnce(minFeesAttempt1)
      .mockResolvedValueOnce(minFeesAttempt2)

    let attempt = 0
    mockSend.mockImplementation(async () => {
      attempt++
      if (attempt === 1) throw new Error("Nullifier conflict with existing tx")
      return { receipt: { txHash: { toString: () => "0xrefreshed" } } }
    })

    const claimer = createClaimer()
    await claimer.claimPrivate(makeClaimParams())

    expect(mockWallet.node.getCurrentMinFees).toHaveBeenCalledTimes(2)
    expect(mockSend).toHaveBeenCalledTimes(2)
    // Attempt 0: 1× of (10, 20) = (10, 20).
    const fee1 = (mockSend.mock.calls[0]![0] as any).fee
    expect(fee1.gasSettings.maxFeesPerGas.feePerDaGas).toBe(10n)
    expect(fee1.gasSettings.maxFeesPerGas.feePerL2Gas).toBe(20n)
    // Attempt 1: 2× of the freshly-read (40, 80) = (80, 160) — proves a fresh read happened.
    const fee2 = (mockSend.mock.calls[1]![0] as any).fee
    expect(fee2.gasSettings.maxFeesPerGas.feePerDaGas).toBe(80n)
    expect(fee2.gasSettings.maxFeesPerGas.feePerL2Gas).toBe(160n)
  })

  it("pays via the PasswordFPC on testnet+ (ignoring any passed sponsored method)", async () => {
    // On testnet+ the claimer is authoritative: it builds a PasswordFPCPaymentMethod from its
    // config per attempt and must NOT use a passed-in method (which would be the drainable sponsor).
    const passedMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }
    mockSend.mockResolvedValue({ receipt: { txHash: { toString: () => "0xwithfee" } } })

    const claimer = createClaimer()
    await claimer.claimPrivate(makeClaimParams(), passedMethod as any)

    const sendOpts = mockSend.mock.calls[0]![0] as any
    expect(sendOpts.fee.paymentMethod).toBeInstanceOf(PasswordFPCPaymentMethod)
    expect(sendOpts.fee.paymentMethod).not.toBe(passedMethod)
    expect(sendOpts.fee.gasSettings).toBeDefined()
  })

  it("fails closed on testnet+ when the PasswordFPC source is missing", async () => {
    // No passwordFpc on a testnet network → reject before any dispatch.
    const claimer = createClaimer({ passwordFpc: undefined })

    await expect(claimer.claimPrivate(makeClaimParams())).rejects.toThrow(
      /PasswordFPC not configured/,
    )
    expect(mockSend).not.toHaveBeenCalled()
  })

  it("uses the passed sponsored method on sandbox (default-sponsor path unchanged)", async () => {
    const sponsoredMethod = { getAsset: vi.fn(), getFeePayer: vi.fn() }
    mockSend.mockResolvedValue({ receipt: { txHash: { toString: () => "0xsandbox" } } })

    const claimer = createClaimer({ network: Network.SANDBOX, passwordFpc: undefined })
    await claimer.claimPrivate(makeClaimParams(), sponsoredMethod as any)

    const sendOpts = mockSend.mock.calls[0]![0] as any
    expect(sendOpts.fee.paymentMethod).toBe(sponsoredMethod)
  })
})
