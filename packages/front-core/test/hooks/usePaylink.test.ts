import { describe, it, expect, beforeEach, vi } from "vitest"
import React from "react"
import { render, act, waitFor } from "@testing-library/react"

// ---------------------------------------------------------------------------
// Mocks: contexts + TxLifecycleService. The hooks under test pull their
// dependencies through these surfaces; mocking at the module boundary keeps
// the test focused on hook behavior (catch-block discrimination, writer
// ordering, post-submit patch path) without spinning up real PXE/storage.
// ---------------------------------------------------------------------------

const {
  recordPreSubmitPaylinkRow,
  patchTxHashForQueue,
  patchPaylinkSynthRow,
  completeTransaction,
  recordTransaction,
  startTrackingTx,
  releaseTracking,
  getTransactions,
  updateTransaction,
} = vi.hoisted(() => ({
  recordPreSubmitPaylinkRow: vi.fn().mockResolvedValue(undefined),
  patchTxHashForQueue: vi.fn().mockResolvedValue(undefined),
  patchPaylinkSynthRow: vi.fn().mockResolvedValue(undefined),
  completeTransaction: vi.fn().mockResolvedValue(undefined),
  recordTransaction: vi.fn(),
  startTrackingTx: vi.fn().mockResolvedValue("legacy-queue-id"),
  releaseTracking: vi.fn(),
  getTransactions: vi.fn().mockResolvedValue([]),
  updateTransaction: vi.fn().mockResolvedValue(true),
}))

vi.mock("../../src/core/services/transactions/TxLifecycleService", () => ({
  TxLifecycleService: {
    getInstance: vi.fn(() => ({
      recordPreSubmitPaylinkRow,
      patchTxHashForQueue,
      patchPaylinkSynthRow,
      completeTransaction,
      recordTransaction,
      startTrackingTx,
      releaseTracking,
    })),
  },
}))

vi.mock("../../src/core", async () => {
  const actual = await vi.importActual<typeof import("../../src/core")>("../../src/core")
  return {
    ...actual,
    TxLifecycleService: {
      getInstance: vi.fn(() => ({
        recordPreSubmitPaylinkRow,
        patchTxHashForQueue,
        patchPaylinkSynthRow,
        completeTransaction,
        recordTransaction,
        startTrackingTx,
        releaseTracking,
      })),
    },
    TransactionStorage: {
      get: vi.fn(() => ({
        updateTransaction,
        getTransactions,
      })),
    },
  }
})

const { mockObsidionAccount, mockObsidionWallet, mockTokenService, mockAssets } = vi.hoisted(
  () => ({
    mockObsidionAccount: {
      getAddress: () => ({ toString: () => "0xobsidion-account" }),
      // createPaylink hooks call this before createPaylinkContract; the
      // mocked SDK ignores the resolver, so a no-op stub suffices.
      makeSpendMetadataResolver: vi.fn().mockResolvedValue(() => undefined),
    },
    mockObsidionWallet: { _id: "wallet" } as unknown,
    mockTokenService: { _id: "tokenService" } as unknown,
    mockAssets: [
      {
        symbol: "DAI",
        name: "DAI",
        address: "0xbold-address",
        decimals: 6,
        balance: 1000,
        publicBalance: 0,
        privateBalance: 1000,
        balanceAtomic: 0n,
        price: 1,
        change: 0,
        changeAmount: 0,
        logo: "dai.png",
      },
    ],
  }),
)

vi.mock("src/contexts/useAccountContext", () => ({
  useAccountContext: () => ({
    obsidionAccount: mockObsidionAccount,
    getSecretKey: async () => undefined,
  }),
  AccountProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock("src/contexts/useAssetContext", () => ({
  useAssetContext: () => ({ tokenService: mockTokenService, assets: mockAssets }),
  AssetProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock("src/contexts/useAztecContext", () => ({
  useAztecContext: () => ({ obsidionWallet: mockObsidionWallet }),
  AztecProvider: ({ children }: { children: unknown }) => children,
}))
vi.mock("src/contexts/useOidcKeyRegistryContext", () => ({
  useOidcKeyRegistryContext: () => ({
    oidcKeyRegistryAddress: { _aztecAddress: true },
    registryUrl: "https://registry",
    oidcKeyRegistryService: null,
  }),
  OidcKeyRegistryProvider: ({ children }: { children: unknown }) => children,
}))

// ---------------------------------------------------------------------------
// Mock the SDK module so we can swap PaylinkService's claim/refund behavior
// per-test and assert on the call shape. `SubmittedPendingRecordPersistError`,
// the operation registry and the abort helpers are the real ones — they
// discriminate catch paths and need stable identity across the boundary.
// ---------------------------------------------------------------------------

const {
  paylinkServiceClaim,
  paylinkServiceRefund,
  paylinkServiceCreate,
  paylinkServiceComputeHash,
  paylinkServiceGenerateLink,
  paylinkServiceSyncNote,
  paylinkServiceReadDepositMeta,
  PaylinkServiceCtor,
} = vi.hoisted(() => {
  const claim = vi.fn()
  const refund = vi.fn()
  const create = vi.fn()
  const computeHash = vi.fn()
  const generateLink = vi.fn()
  const syncNote = vi.fn()
  const readDepositMeta = vi.fn()
  return {
    paylinkServiceClaim: claim,
    paylinkServiceRefund: refund,
    paylinkServiceCreate: create,
    paylinkServiceComputeHash: computeHash,
    paylinkServiceGenerateLink: generateLink,
    paylinkServiceSyncNote: syncNote,
    paylinkServiceReadDepositMeta: readDepositMeta,
    PaylinkServiceCtor: vi.fn(() => ({
      claimPaylink: claim,
      refundPaylink: refund,
      createPaylinkContract: create,
      computeCommitmentHash: computeHash,
      generatePaymentLink: generateLink,
      sync_note: syncNote,
      readDepositMeta,
      // U2b: usePaylink calls paylinkService.setTeeSigner reactively to
      // fan the AssetContext signer through. Stub a no-op here so the
      // existing tests still pass without exercising the fan-in path
      // (covered in usePaylinkTeeSigner.test.tsx).
      setTeeSigner: vi.fn(),
    })),
  }
})

vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    PaylinkService: PaylinkServiceCtor,
    ContractService: {
      getInstance: vi.fn(() => ({})),
    },
  }
})

// Import AFTER mocks so the hook resolves them.
import { usePaylink } from "../../src/hooks/usePaylink"
import { usePaylinkEmail } from "../../src/hooks/usePaylinkEmail"
import {
  PAYLINK_ALREADY_SPENT_MESSAGE,
  isRefundInFlight,
  markRefundInFlight,
  clearRefundInFlight,
} from "../../src/core"
import {
  PaylinkActionEnum,
  QueueStatus,
  SubmittedPendingRecordPersistError,
  currentOperation,
  makeAbortError,
} from "@obsidion/sdk"
import { provingProgress } from "@obsidion/proving-progress"
import { Fr } from "@aztec/aztec.js/fields"

// PaylinkParams stub. Real shape requires Fr instances + a
// fake-hex txHash; the SDK is mocked so only field presence matters.
const fakeFr = () => Fr.random()
const stubPaylinkParams = () => ({
  secret: fakeFr(),
  paylinkType: "paylinkDirect",
  classId: fakeFr(),
  chainId: 31337,
  rollupVersion: 1,
})

// Result of a successful `createPaylinkContract` — the create paths read
// `.txHash` (the submit boundary), `.secret`/`.fallbackSecret` (patchPaylinkSynthRow).
const stubCreatedParams = (txHash: string) => ({
  secret: fakeFr(),
  fallbackSecret: fakeFr(),
  txHash,
  paylinkType: "paylinkDirect",
  classId: fakeFr(),
  chainId: 31337,
  rollupVersion: 1,
})

// Valid BN254-safe address so `AztecAddress.fromString(selectedAsset.address)`
// (called in the create path, NOT mocked) parses. mockAssets[0]'s
// "0xbold-address" is not valid hex and only suits the claim/refund paths.
const createAsset = {
  symbol: "DAI",
  name: "DAI",
  address: "0x" + "01".repeat(32),
  decimals: 6,
  balance: 1000,
  publicBalance: 0,
  privateBalance: 1000,
  balanceAtomic: 0n,
  price: 1,
  change: 0,
  changeAmount: 0,
  logo: "dai.png",
}

const renderUsePaylink = () => {
  const result: { current: ReturnType<typeof usePaylink> | null } = { current: null }
  const Wrapper = () => {
    result.current = usePaylink()
    return null
  }
  const { unmount } = render(React.createElement(Wrapper))
  return { result: result as { current: ReturnType<typeof usePaylink> }, unmount }
}

const renderUsePaylinkEmail = () => {
  const result: { current: ReturnType<typeof usePaylinkEmail> | null } = { current: null }
  const Wrapper = () => {
    result.current = usePaylinkEmail()
    return null
  }
  const { unmount } = render(React.createElement(Wrapper))
  return { result: result as { current: ReturnType<typeof usePaylinkEmail> }, unmount }
}

const waitForServiceReady = async (result: {
  current: { paylinkService: unknown }
}): Promise<void> => {
  await waitFor(() => expect(result.current.paylinkService).not.toBeNull(), { timeout: 2000 })
}

const buildClaimResult = (txHash = "0xdeadbeef") => ({
  txHash: Promise.resolve(txHash),
  txPromise: Promise.resolve({ txHash, receipt: {} }),
})

// Asset stub for the create hooks. Only the fields the hook reads matter
// (decimals + address for initParams; symbol/name/logo/price for the synth
// row token snapshot). `address` must be a valid 32-byte hex — the create
// flow runs it through the REAL `AztecAddress.fromString`.
const stubAsset = () => ({
  symbol: "DAI",
  name: "DAI",
  address: "0x" + "01".repeat(32),
  decimals: 6,
  balance: 1000,
  publicBalance: 0,
  privateBalance: 1000,
  balanceAtomic: 0n,
  price: 1,
  change: 0,
  changeAmount: 0,
  logo: "dai.png",
})

// createPaylinkContract return stub. The hook reads txHash + stringifiable
// secret/fallbackSecret off it; the mocked SDK never inspects the
// initParams we assert against.
const buildCreateResult = (txHash = "0xcreate") => ({
  txHash,
  secret: fakeFr(),
  fallbackSecret: fakeFr(),
  classId: fakeFr(),
  chainId: 31337,
  rollupVersion: 1,
})

beforeEach(() => {
  vi.clearAllMocks()
  provingProgress.clearOperationContext()
  getTransactions.mockResolvedValue([])
  updateTransaction.mockResolvedValue(true)
})

// ===========================================================================
// usePaylink.claimDirectPaylink — paylink-claim / flavor: "direct"
// ===========================================================================
describe("usePaylink.claimDirectPaylink", () => {
  it("calls recordPreSubmitPaylinkRow BEFORE claimPaylink with kind=paylink-claim, flavor=direct", async () => {
    paylinkServiceClaim.mockResolvedValue(buildClaimResult("0xtx1"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let order: string[] = []
    recordPreSubmitPaylinkRow.mockImplementation(async () => {
      order.push("writer")
    })
    paylinkServiceClaim.mockImplementation(async () => {
      order.push("sdk")
      return buildClaimResult("0xtx1")
    })

    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })

    expect(order).toEqual(["writer", "sdk"])
    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.objectContaining({
        kind: "paylink-claim",
        action: PaylinkActionEnum.CLAIM,
        flavor: "direct",
      }),
    )
    expect(paylinkServiceClaim).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.objectContaining({
        operationId: expect.any(String),
        kind: "paylink-claim",
      }),
    )
    expect(patchTxHashForQueue).toHaveBeenCalledWith("legacy-queue-id", "0xtx1")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("records the note amount on the claim row and lands the deposit memo after dispatch; a failed note read writes unknown amount", async () => {
    paylinkServiceClaim.mockResolvedValue(buildClaimResult("0xtx1"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    paylinkServiceSyncNote.mockResolvedValueOnce({ amount: 5_000_000n })
    paylinkServiceReadDepositMeta.mockResolvedValueOnce({
      memo: "for the tickets",
      from: "0x1",
      meta: [],
    })
    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })
    expect(recordPreSubmitPaylinkRow).toHaveBeenLastCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.objectContaining({
        token: expect.objectContaining({ amount: 5, hasUnknownAmount: false }),
      }),
    )
    await waitFor(() =>
      expect(patchPaylinkSynthRow).toHaveBeenCalledWith("legacy-queue-id", {
        memo: "for the tickets",
      }),
    )
    patchPaylinkSynthRow.mockClear()

    paylinkServiceSyncNote.mockRejectedValueOnce(new Error("note not synced"))
    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })
    expect(recordPreSubmitPaylinkRow).toHaveBeenLastCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.objectContaining({
        token: expect.objectContaining({ amount: 0, hasUnknownAmount: true }),
      }),
    )
    expect(recordPreSubmitPaylinkRow).toHaveBeenLastCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.not.objectContaining({ memo: expect.anything() }),
    )
    expect(patchPaylinkSynthRow).not.toHaveBeenCalled()
    unmount()
  })

  it("sdk AbortError → one CANCELLED write, returns without throw", async () => {
    paylinkServiceClaim.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res
    await act(async () => {
      res = await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(res).toMatchObject({ success: false, error: "AbortError" })
    unmount()
  })

  it("AbortError raised while the sdk call is in flight → one CANCELLED write", async () => {
    paylinkServiceClaim.mockImplementation(async () => {
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledTimes(1)
    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("an AbortError is never routed to FAILED", async () => {
    paylinkServiceClaim.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("SubmittedPendingRecordPersistError: hook does NOT mark FAILED", async () => {
    const persistErr = new SubmittedPendingRecordPersistError("0xpartialTx", new Error("disk full"))
    paylinkServiceClaim.mockRejectedValue(persistErr)
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("Non-cancel error: hook writes FAILED via completeTransaction", async () => {
    paylinkServiceClaim.mockRejectedValue(new Error("boom"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimDirectPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      "boom",
    )
    unmount()
  })
})

// ===========================================================================
// usePaylink.refundPaylink — paylink-refund / flavor: "direct"
// ===========================================================================
describe("usePaylink.refundPaylink", () => {
  it("calls writer BEFORE refundPaylink with kind=paylink-refund", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xref1"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.objectContaining({
        kind: "paylink-refund",
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "direct",
      }),
    )
    const refundOpts = paylinkServiceRefund.mock.calls[0]?.at(-1)
    expect(refundOpts).toMatchObject({
      operationId: expect.any(String),
      kind: "paylink-refund",
    })
    expect(patchTxHashForQueue).toHaveBeenCalledWith("legacy-queue-id", "0xref1")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("sdk AbortError → CANCELLED", async () => {
    paylinkServiceRefund.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("AbortError raised while the sdk call is in flight → one CANCELLED write", async () => {
    paylinkServiceRefund.mockImplementation(async () => {
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledTimes(1)
    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("Persist error → no FAILED write", async () => {
    paylinkServiceRefund.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("Non-cancel error → FAILED via completeTransaction", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("boom-refund"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      "boom-refund",
    )
    unmount()
  })
})

// ===========================================================================
// refund reads storage, already-spent backstop, double-refund guard. Storage
// is the source of truth; the reconstruction of params happens at the caller,
// so these exercise the forwarding + the hook-side guards/mapping.
// ===========================================================================
describe("usePaylink.refundPaylink — storage-driven refund (Units 3 & 4)", () => {
  it("forwards the params to PaylinkService.refundPaylink without a branch flag", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xrefund"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    // The contract decides in-window vs expired from chain time; the link is the only input.
    expect(paylinkServiceRefund).toHaveBeenCalledTimes(1)
    expect(paylinkServiceRefund.mock.calls[0]?.[0]).toMatchObject({ paylinkType: "paylinkDirect" })
    expect(paylinkServiceRefund.mock.calls[0]?.[1]).toMatchObject({ kind: "paylink-refund" })
    unmount()
  })

  it("maps an already-nullified revert to the friendly already-claimed message", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("Existing nullifier in the tree"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    // Still terminalizes the refund row FAILED (with the friendly message), but
    // never surfaces the raw revert.
    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      PAYLINK_ALREADY_SPENT_MESSAGE,
    )
    unmount()
  })

  it("maps an already-nullified revert that surfaces in the receipt, keeping the hash", async () => {
    paylinkServiceRefund.mockImplementation(async () => {
      currentOperation()!.submittedTxHash = "0xrefund"
      return {
        txHash: Promise.resolve({ toString: () => "0xrefund" }),
        txPromise: Promise.reject(new Error("Existing nullifier in the tree")),
      }
    })
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string; txHash?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    expect(res?.txHash).toBe("0xrefund")
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("does NOT map fee/network errors as already-claimed (falls through to FAILED)", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("network request failed"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    expect(res?.error).toBe("network request failed")
    expect(res?.error).not.toBe(PAYLINK_ALREADY_SPENT_MESSAGE)
    unmount()
  })

  it("pre-flight: aborts before submit when the PAY row is already isRefunded", async () => {
    const params = stubPaylinkParams()
    getTransactions.mockResolvedValue([
      {
        emailPaymentAction: "Pay To Email",
        payToEmailSecret: params.secret.toString(),
        obsidionAccountAddress: "0xobsidion-account",
        isRefunded: true,
      },
    ])
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(params as never)
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    // Never submitted: no pre-submit row, no SDK call.
    expect(recordPreSubmitPaylinkRow).not.toHaveBeenCalled()
    expect(paylinkServiceRefund).not.toHaveBeenCalled()
    unmount()
  })

  it("pre-flight: blocks a second refund while one for the same paylink is in-flight", async () => {
    const params = stubPaylinkParams()
    // Simulate a refund already mid-flight for this paylink (the in-flight set
    // is process-wide so two refund triggers can't both submit).
    markRefundInFlight(params.secret.toString())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(params as never)
    })

    expect(res).toMatchObject({ success: false })
    expect(res?.error).toMatch(/already in progress/i)
    // Blocked before the SDK and before a pre-submit row was written.
    expect(paylinkServiceRefund).not.toHaveBeenCalled()
    expect(recordPreSubmitPaylinkRow).not.toHaveBeenCalled()
    clearRefundInFlight(params.secret.toString())
    unmount()
  })

  it("marks the original PAY row refunded only on terminal success (not eager-on-submit)", async () => {
    const params = stubPaylinkParams()
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xok"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(params as never)
    })

    // markTransactionAsRefunded runs after `await result.txPromise` → updates
    // the PAY row (matcher keys on payToEmailSecret + account). Confirms the
    // matcher reaches a direct paylink row.
    expect(updateTransaction).toHaveBeenCalled()
    unmount()
  })

  it("aborted refund (no terminal success) does NOT mark the row refunded", async () => {
    paylinkServiceRefund.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(stubPaylinkParams() as never)
    })

    // Pre-flight row lookup may run; marking (updateTransaction) must NOT.
    expect(updateTransaction).not.toHaveBeenCalled()
    unmount()
  })
})

// ===========================================================================
// usePaylink.refundPaylink — bug-fix regressions
//   (i)   in-flight guard marked synchronously BEFORE the pre-flight await
//   (iii) account captured at start is used for markTransactionAsRefunded even
//         if the live account switches mid-prove
// ===========================================================================
describe("usePaylink.refundPaylink — bug-fix regressions (U1)", () => {
  it("(i) marks in-flight BEFORE the pre-flight getTransactions await", async () => {
    const params = stubPaylinkParams()
    const secret = params.secret.toString()
    let flagWhenLookupRan = false
    getTransactions.mockImplementation(async () => {
      // If the guard was set synchronously before this await, it's already
      // visible here — closing the check-then-mark TOCTOU window.
      flagWhenLookupRan = isRefundInFlight(secret)
      return []
    })
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xinflight"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(params as never)
    })

    expect(flagWhenLookupRan).toBe(true)
    // Guard released in finally.
    expect(isRefundInFlight(secret)).toBe(false)
    clearRefundInFlight(secret)
    unmount()
  })

  it("(iii) uses the account captured at start for markTransactionAsRefunded after a mid-prove switch", async () => {
    const params = stubPaylinkParams()
    const secret = params.secret.toString()
    const ORIGINAL = "0xobsidion-account" // mockObsidionAccount's address at start
    const SWITCHED = "0xswitched-account"

    // Resolve the refund, then flip the live account before txPromise settles.
    paylinkServiceRefund.mockImplementation(async () => ({
      txHash: Promise.resolve("0xacct"),
      txPromise: Promise.resolve({ txHash: "0xacct", receipt: {} }).then((v) => {
        mockObsidionAccount.getAddress = () => ({ toString: () => SWITCHED })
        return v
      }),
    }))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(params as never)
    })

    expect(updateTransaction).toHaveBeenCalledTimes(1)
    const matcher = updateTransaction.mock.calls[0]?.[0] as (tx: unknown) => boolean
    const rowFor = (account: string) => ({
      emailPaymentAction: "Pay To Email",
      payToEmailSecret: secret,
      obsidionAccountAddress: account,
    })
    // The matcher was built from the captured (original) account, not the
    // switched-to one — so it marks the original account's row, never the new.
    expect(matcher(rowFor(ORIGINAL))).toBe(true)
    expect(matcher(rowFor(SWITCHED))).toBe(false)

    // Restore the stub for subsequent tests.
    mockObsidionAccount.getAddress = () => ({ toString: () => ORIGINAL })
    clearRefundInFlight(secret)
    unmount()
  })
})

describe("usePaylinkEmail.refundPayment — storage-driven refund (Units 3 & 4)", () => {
  it("maps an already-nullified revert to the friendly already-claimed message", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("nullifier already exists"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    unmount()
  })

  it("pre-flight: aborts before submit when the PAY row is already isRefunded", async () => {
    const params = stubPaylinkParams()
    getTransactions.mockResolvedValue([
      {
        emailPaymentAction: "Pay To Email",
        payToEmailSecret: params.secret.toString(),
        obsidionAccountAddress: "0xobsidion-account",
        isRefunded: true,
      },
    ])
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPayment(params as never)
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    expect(paylinkServiceRefund).not.toHaveBeenCalled()
    unmount()
  })

  it("email refund marking still works on terminal success (no regression)", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xemailok"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(updateTransaction).toHaveBeenCalled()
    unmount()
  })

  // Bug-fix regressions  — same three fixes as the
  // direct path, applied to refundPayment.
  it("(i) marks in-flight BEFORE the pre-flight getTransactions await", async () => {
    const params = stubPaylinkParams()
    const secret = params.secret.toString()
    let flagWhenLookupRan = false
    getTransactions.mockImplementation(async () => {
      flagWhenLookupRan = isRefundInFlight(secret)
      return []
    })
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xe-inflight"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(params as never)
    })

    expect(flagWhenLookupRan).toBe(true)
    expect(isRefundInFlight(secret)).toBe(false)
    clearRefundInFlight(secret)
    unmount()
  })
})

// ===========================================================================
// usePaylinkEmail.claimZkPayment — paylink-claim / flavor: "zk"
// ===========================================================================
describe("usePaylinkEmail.claimZkPayment", () => {
  const zkProofStub = { vkey: [], proof: [], public_inputs: [] }

  it("writes row with flavor=zk and forwards kind=paylink-claim", async () => {
    paylinkServiceClaim.mockResolvedValue(buildClaimResult("0xtxZ"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimZkPayment(stubPaylinkParams() as never, zkProofStub)
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.objectContaining({
        kind: "paylink-claim",
        action: PaylinkActionEnum.CLAIM,
        flavor: "zk",
      }),
    )
    const claimOpts = paylinkServiceClaim.mock.calls[0]?.at(-1)
    expect(claimOpts).toMatchObject({ operationId: expect.any(String), kind: "paylink-claim" })
    expect(patchTxHashForQueue).toHaveBeenCalledWith("legacy-queue-id", "0xtxZ")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("sdk AbortError → CANCELLED", async () => {
    paylinkServiceClaim.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimZkPayment(stubPaylinkParams() as never, zkProofStub)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("AbortError raised while the sdk call is in flight → one CANCELLED write", async () => {
    paylinkServiceClaim.mockImplementation(async () => {
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimZkPayment(stubPaylinkParams() as never, zkProofStub)
    })

    expect(completeTransaction).toHaveBeenCalledTimes(1)
    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("Persist error → no FAILED", async () => {
    paylinkServiceClaim.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimZkPayment(stubPaylinkParams() as never, zkProofStub)
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("Non-cancel error → FAILED", async () => {
    paylinkServiceClaim.mockRejectedValue(new Error("boom-zk"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimZkPayment(stubPaylinkParams() as never, zkProofStub)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      "boom-zk",
    )
    unmount()
  })
})

// ===========================================================================
// usePaylinkEmail.refundPayment — paylink-refund / flavor: "email"
// ===========================================================================
describe("usePaylinkEmail.refundPayment", () => {
  it("writes row with kind=paylink-refund, flavor=email and forwards opts", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xtxER"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "legacy-queue-id",
      expect.any(String),
      expect.objectContaining({
        kind: "paylink-refund",
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "email",
      }),
    )
    const refundOpts = paylinkServiceRefund.mock.calls[0]?.at(-1)
    expect(refundOpts).toMatchObject({ operationId: expect.any(String), kind: "paylink-refund" })
    expect(patchTxHashForQueue).toHaveBeenCalledWith("legacy-queue-id", "0xtxER")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("sdk AbortError → CANCELLED", async () => {
    paylinkServiceRefund.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("AbortError raised while the sdk call is in flight → one CANCELLED write", async () => {
    paylinkServiceRefund.mockImplementation(async () => {
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledTimes(1)
    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    unmount()
  })

  it("Persist error → no FAILED", async () => {
    paylinkServiceRefund.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("Non-cancel error → FAILED", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("boom-email-refund"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(stubPaylinkParams() as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      "boom-email-refund",
    )
    unmount()
  })
})

// ===========================================================================
// Create-flow expiry window — neutral expirySecondsOverride (Unit 1)
//
// The create hooks compute `until_claimable` from either the optional
// override (when a positive finite number) or the day path; `from_claimable`
// is always `now`. These assert the ACTUAL initParams handed to the mocked
// createPaylinkContract so a mis-wire is caught (not just a return value).
// ===========================================================================
const createInitParams = () => paylinkServiceCreate.mock.calls[0]?.[0]

const expectWindow = (deltaSeconds: number) => {
  const initParams = createInitParams()
  expect(initParams).toBeDefined()
  const { window } = initParams
  expect(window.untilClaimable - window.fromClaimable).toBe(BigInt(deltaSeconds))
  // Refund window runs from creation to expiry (paylinkWindows default).
  expect(window.refundableUntil).toBe(window.untilClaimable)
}

describe("usePaylink.createDirectPaylink — expiry window (Unit 1)", () => {
  beforeEach(() => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockResolvedValue(buildCreateResult("0xcreate-d"))
    paylinkServiceGenerateLink.mockResolvedValue("https://paylink")
  })

  it("override 300 → until_claimable == from_claimable + 300", async () => {
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.createDirectPaylink("10", 7, stubAsset() as never, undefined, 300)
    })

    expectWindow(300)
    unmount()
  })

  it("no override → until_claimable == from_claimable + expirationDays*86400 (production path unchanged)", async () => {
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.createDirectPaylink("10", 7, stubAsset() as never)
    })

    expectWindow(7 * 86400)
    unmount()
  })

  it("non-positive / non-finite override is ignored (falls back to day path)", async () => {
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    for (const bad of [0, -300, NaN, Infinity]) {
      paylinkServiceCreate.mockClear()
      await act(async () => {
        await result.current.createDirectPaylink("10", 15, stubAsset() as never, undefined, bad)
      })
      expectWindow(15 * 86400)
    }
    unmount()
  })
})

// usePaylink.createDirectPaylink — paylink-create / flavor: "direct"
//
// The create path crosses an on-chain submit boundary once the wallet records the accepted hash
// on the live operation. A throw AFTER that boundary (patch / link-generation) must NOT be
// mis-classified FAILED — it returns `submittedTrackingFailed: true` so the row is left for
// reconciliation. A throw BEFORE the boundary keeps the generic FAILED behavior.
// ===========================================================================
describe("usePaylink.createDirectPaylink", () => {
  it("post-submit failure (generatePaymentLink throws) → submittedTrackingFailed, no FAILED write", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockImplementation(async () => {
      currentOperation()!.submittedTxHash = "0xsubmitted-direct"
      return stubCreatedParams("0xsubmitted-direct")
    })
    paylinkServiceGenerateLink.mockRejectedValue(new Error("link backend down"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createDirectPaylink>> | undefined
    await act(async () => {
      res = await result.current.createDirectPaylink("5", 7, createAsset as never)
    })

    expect(res).toMatchObject({
      success: false,
      submittedTrackingFailed: true,
      txHash: "0xsubmitted-direct",
      queueId: "legacy-queue-id",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("pre-submit failure (createPaylinkContract throws) → FAILED, no submittedTrackingFailed", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockRejectedValue(new Error("boom"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createDirectPaylink>> | undefined
    await act(async () => {
      res = await result.current.createDirectPaylink("5", 7, createAsset as never)
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      "boom",
    )
    expect(res).not.toHaveProperty("submittedTrackingFailed")
    unmount()
  })

  it("happy path → success with txHash + paymentLink, no FAILED write", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockResolvedValue(stubCreatedParams("0xhappy-direct"))
    paylinkServiceGenerateLink.mockResolvedValue("https://paylink/x")
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createDirectPaylink>> | undefined
    await act(async () => {
      res = await result.current.createDirectPaylink("5", 7, createAsset as never)
    })

    expect(res).toMatchObject({
      success: true,
      txHash: "0xhappy-direct",
      paymentLink: "https://paylink/x",
      queueId: "legacy-queue-id",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })
})

describe("usePaylinkEmail.createEmailPaylink — expiry window (Unit 1)", () => {
  beforeEach(() => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockResolvedValue(buildCreateResult("0xcreate-e"))
    paylinkServiceGenerateLink.mockResolvedValue("https://paylink")
  })

  it("override 300 → until_claimable == from_claimable + 300 (parity with direct)", async () => {
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.createEmailPaylink(
        "10",
        7,
        "user@example.com",
        stubAsset() as never,
        undefined,
        300,
      )
    })

    expectWindow(300)
    unmount()
  })

  it("no override → until_claimable == from_claimable + expirationDays*86400 (production path unchanged)", async () => {
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.createEmailPaylink("10", 7, "user@example.com", stubAsset() as never)
    })

    expectWindow(7 * 86400)
    unmount()
  })

  it("non-positive / non-finite override is ignored (falls back to day path)", async () => {
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    for (const bad of [0, -300, NaN, Infinity]) {
      paylinkServiceCreate.mockClear()
      await act(async () => {
        await result.current.createEmailPaylink(
          "10",
          15,
          "user@example.com",
          stubAsset() as never,
          undefined,
          bad,
        )
      })
      expectWindow(15 * 86400)
    }
    unmount()
  })
})

// ===========================================================================
// usePaylinkEmail.createEmailPaylink — paylink-create / flavor: "email"
// Structurally identical to createDirectPaylink (the email hook's own
// comments point back to usePaylink.ts for the rationale).
// ===========================================================================
describe("usePaylinkEmail.createEmailPaylink", () => {
  it("post-submit failure (generatePaymentLink throws) → submittedTrackingFailed, no FAILED write", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockImplementation(async () => {
      currentOperation()!.submittedTxHash = "0xsubmitted-email"
      return stubCreatedParams("0xsubmitted-email")
    })
    paylinkServiceGenerateLink.mockRejectedValue(new Error("link backend down"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createEmailPaylink>> | undefined
    await act(async () => {
      res = await result.current.createEmailPaylink(
        "5",
        7,
        "alice@example.com",
        createAsset as never,
      )
    })

    expect(res).toMatchObject({
      success: false,
      submittedTrackingFailed: true,
      txHash: "0xsubmitted-email",
      queueId: "legacy-queue-id",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("pre-submit failure (createPaylinkContract throws) → FAILED, no submittedTrackingFailed", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockRejectedValue(new Error("boom"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createEmailPaylink>> | undefined
    await act(async () => {
      res = await result.current.createEmailPaylink(
        "5",
        7,
        "alice@example.com",
        createAsset as never,
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      undefined,
      "boom",
    )
    expect(res).not.toHaveProperty("submittedTrackingFailed")
    unmount()
  })

  it("happy path → success with txHash + paymentLink, no FAILED write", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockResolvedValue(stubCreatedParams("0xhappy-email"))
    paylinkServiceGenerateLink.mockResolvedValue("https://paylink/x")
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createEmailPaylink>> | undefined
    await act(async () => {
      res = await result.current.createEmailPaylink(
        "5",
        7,
        "alice@example.com",
        createAsset as never,
      )
    })

    expect(res).toMatchObject({
      success: true,
      txHash: "0xhappy-email",
      paymentLink: "https://paylink/x",
      queueId: "legacy-queue-id",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "legacy-queue-id",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })
})
