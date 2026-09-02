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
  getTransactions,
  updateTransaction,
} = vi.hoisted(() => ({
  recordPreSubmitPaylinkRow: vi.fn().mockResolvedValue(undefined),
  patchTxHashForQueue: vi.fn().mockResolvedValue(undefined),
  patchPaylinkSynthRow: vi.fn().mockResolvedValue(undefined),
  completeTransaction: vi.fn().mockResolvedValue(undefined),
  recordTransaction: vi.fn(),
  startTrackingTx: vi.fn().mockResolvedValue("legacy-queue-id"),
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
// per-test and assert on the call shape. `isPaylinkPreDispatchAbortError` and
// `SubmittedPendingRecordPersistError` are the real ones — they discriminate
// catch paths and need stable identity across the boundary.
// ---------------------------------------------------------------------------

const {
  paylinkServiceClaim,
  paylinkServiceRefund,
  paylinkServiceCreate,
  paylinkServiceComputeHash,
  paylinkServiceGenerateLink,
  paylinkServiceSyncNote,
  PaylinkServiceCtor,
} = vi.hoisted(() => {
  const claim = vi.fn()
  const refund = vi.fn()
  const create = vi.fn()
  const computeHash = vi.fn()
  const generateLink = vi.fn()
  const syncNote = vi.fn()
  return {
    paylinkServiceClaim: claim,
    paylinkServiceRefund: refund,
    paylinkServiceCreate: create,
    paylinkServiceComputeHash: computeHash,
    paylinkServiceGenerateLink: generateLink,
    paylinkServiceSyncNote: syncNote,
    PaylinkServiceCtor: vi.fn(() => ({
      claimPaylink: claim,
      refundPaylink: refund,
      createPaylinkContract: create,
      computeCommitmentHash: computeHash,
      generatePaymentLink: generateLink,
      readDepositMeta: syncNote,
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
  makePaylinkPreDispatchAbortError,
  makeAbortError,
} from "@obsidion/sdk"
import { Fr } from "@aztec/aztec.js/fields"

// PaylinkParams stub. Real shape requires Fr instances + a
// fake-hex txHash; the SDK is mocked so only field presence matters.
const fakeFr = () => Fr.random()
const stubPaylinkParams = () => ({
  secret: fakeFr(),
  initHash: fakeFr(),
  taggingPublicKey: fakeFr(),
  // Truthy stub so the refund hooks' `if (!taggingSecret)` guard passes; the
  // mocked SDK refundPaylink never reads its value.
  taggingSecret: fakeFr(),
  // BN254-safe hex (small value, well under field modulus) so Fr.fromString
  // inside refundPaylink doesn't reject in the mocked SDK path.
  txHash: "0x" + "01".repeat(32),
  paylinkType: "paylinkDirect",
  amount: 5_000_000n, // 5 DAI at 6 decimals
})

// Result of a successful `createPaylinkContract` — the create paths read
// `.txHash` (the submit boundary), `.secret`/`.initHash` (patchPaylinkSynthRow).
const stubCreatedParams = (txHash: string) => ({
  secret: fakeFr(),
  initHash: fakeFr(),
  txHash,
  paylinkType: "paylinkDirect",
  amount: 5_000_000n,
  ciphertext: [] as Fr[],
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
// secret/initHash/taggingSecret off it; the mocked SDK never inspects the
// initParams we assert against.
const buildCreateResult = (txHash = "0xcreate") => ({
  txHash,
  secret: fakeFr(),
  initHash: fakeFr(),
  taggingSecret: fakeFr(),
})

beforeEach(() => {
  vi.clearAllMocks()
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
      await result.current.claimDirectPaylink(
        { queueId: "q-1", operationId: "op-1" },
        stubPaylinkParams() as never,
        { isCancelled: () => false },
      )
    })

    expect(order).toEqual(["writer", "sdk"])
    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "q-1",
      "op-1",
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
        operationId: "op-1",
        kind: "paylink-claim",
        isCancelled: expect.any(Function),
      }),
    )
    expect(patchTxHashForQueue).toHaveBeenCalledWith("q-1", "0xtx1")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "q-1",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("patches the escrowed memo onto the claim row after the row; a failed note read patches nothing", async () => {
    paylinkServiceClaim.mockResolvedValue(buildClaimResult("0xtx1"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    paylinkServiceSyncNote.mockResolvedValueOnce({ memo: "for the tickets", from: "0x1", meta: [] })
    await act(async () => {
      await result.current.claimDirectPaylink(
        { queueId: "q-1", operationId: "op-1" },
        stubPaylinkParams() as never,
        { isCancelled: () => false },
      )
    })
    expect(recordPreSubmitPaylinkRow).toHaveBeenLastCalledWith(
      "q-1",
      "op-1",
      expect.not.objectContaining({ memo: expect.anything() }),
    )
    await vi.waitFor(() =>
      expect(patchPaylinkSynthRow).toHaveBeenCalledWith("q-1", { memo: "for the tickets" }),
    )

    paylinkServiceSyncNote.mockRejectedValueOnce(new Error("note not synced"))
    await act(async () => {
      await result.current.claimDirectPaylink(
        { queueId: "q-2", operationId: "op-2" },
        stubPaylinkParams() as never,
        { isCancelled: () => false },
      )
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(patchPaylinkSynthRow).not.toHaveBeenCalledWith("q-2", expect.anything())
    unmount()
  })

  it("pre-dispatch cancel: isCancelled() at the gate writes CANCELLED and skips SDK", async () => {
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimDirectPaylink(
        { queueId: "q-cancel", operationId: "op-cancel" },
        stubPaylinkParams() as never,
        { isCancelled: () => true, onPreDispatchAbortTerminalized },
      )
    })

    expect(paylinkServiceClaim).not.toHaveBeenCalled()
    expect(completeTransaction).toHaveBeenCalledWith(
      "q-cancel",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("MARKED SDK AbortError: hook writes CANCELLED + fires callback, returns without throw", async () => {
    paylinkServiceClaim.mockRejectedValue(makePaylinkPreDispatchAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    let res
    await act(async () => {
      res = await result.current.claimDirectPaylink(
        { queueId: "q-marked", operationId: "op-marked" },
        stubPaylinkParams() as never,
        { isCancelled: () => false, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "q-marked",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    expect(res).toMatchObject({ success: false, error: "AbortError" })
    unmount()
  })

  it("UNMARKED wallet AbortError (user cancels mid-await): hook does NOT write CANCELLED and does NOT fire callback (orchestrator owns terminalize)", async () => {
    // Realistic flow: pre-dispatch gate sees isCancelled=false (user hasn't
    // tapped Cancel yet) and lets the SDK call through. The wallet's
    // sendTx is inside withProvingScope; the user taps Cancel during the
    // await; cancelRequestedRef flips to true; the wallet's outer-catch
    // emits cancelled-local + throws AbortError. At catch time the hook
    // sees an AbortError + isCancelled=true → silent return.
    let cancelled = false
    paylinkServiceClaim.mockImplementation(async () => {
      cancelled = true
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimDirectPaylink(
        { queueId: "q-unmarked", operationId: "op-unmarked" },
        stubPaylinkParams() as never,
        { isCancelled: () => cancelled, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalled()
    expect(onPreDispatchAbortTerminalized).not.toHaveBeenCalled()
    unmount()
  })

  it("UNMARKED AbortError-shaped error + isCancelled=false: routed to FAILED", async () => {
    // Simulates a non-cancel dependency throwing an AbortError-shaped error
    // (third-party lib, network adapter) while the user did not request
    // cancellation. The hook must NOT silently swallow this — fall through
    // to the FAILED path so the row reaches a terminal state and the user
    // sees the failure.
    paylinkServiceClaim.mockRejectedValue(makeAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimDirectPaylink(
        { queueId: "q-spurious", operationId: "op-spurious" },
        stubPaylinkParams() as never,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "q-spurious",
      QueueStatus.FAILED,
      undefined,
      "AbortError",
    )
    unmount()
  })

  it("SubmittedPendingRecordPersistError: hook does NOT mark FAILED", async () => {
    const persistErr = new SubmittedPendingRecordPersistError("0xpartialTx", new Error("disk full"))
    paylinkServiceClaim.mockRejectedValue(persistErr)
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimDirectPaylink(
        { queueId: "q-persist", operationId: "op-persist" },
        stubPaylinkParams() as never,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "q-persist",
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
      await result.current.claimDirectPaylink(
        { queueId: "q-fail", operationId: "op-fail" },
        stubPaylinkParams() as never,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "q-fail",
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
  it("calls writer BEFORE refundPaylink with kind=paylink-refund and forwards isCancelled", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xref1"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "rq-1", operationId: "rop-1" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "rq-1",
      "rop-1",
      expect.objectContaining({
        kind: "paylink-refund",
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "direct",
      }),
    )
    const refundOpts = paylinkServiceRefund.mock.calls[0]?.at(-1)
    expect(refundOpts).toMatchObject({
      operationId: "rop-1",
      kind: "paylink-refund",
    })
    expect(typeof refundOpts.isCancelled).toBe("function")
    expect(patchTxHashForQueue).toHaveBeenCalledWith("rq-1", "0xref1")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "rq-1",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("MARKED AbortError → CANCELLED + onPreDispatchAbortTerminalized", async () => {
    paylinkServiceRefund.mockRejectedValue(makePaylinkPreDispatchAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "rq-mark", operationId: "rop-mark" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "rq-mark",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("UNMARKED AbortError (user cancels mid-await) → no terminal write, silent return (orchestrator owns terminalize)", async () => {
    let cancelled = false
    paylinkServiceRefund.mockImplementation(async () => {
      cancelled = true
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "rq-un", operationId: "rop-un" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => cancelled, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalled()
    expect(onPreDispatchAbortTerminalized).not.toHaveBeenCalled()
    unmount()
  })

  it("Persist error → no FAILED write", async () => {
    paylinkServiceRefund.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "rq-persist", operationId: "rop-persist" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "rq-persist",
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
      await result.current.refundPaylink(
        { queueId: "rq-fail", operationId: "rop-fail" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "rq-fail",
      QueueStatus.FAILED,
      undefined,
      "boom-refund",
    )
    unmount()
  })
})

// ===========================================================================
// refund reads storage, grace/expired selection, already-spent
// backstop, double-refund guard. Storage is the source of truth; the
// reconstruction of params happens at the caller, so these exercise the
// gracePeriod boolean forwarding + the hook-side guards/mapping.
// ===========================================================================
describe("usePaylink.refundPaylink — storage-driven refund (Units 3 & 4)", () => {
  it("forwards gracePeriod=true → refund_pre_claim selected (grace window)", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xgrace"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "g-1", operationId: "gop-1" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    // The hook passes gracePeriod straight through as the 6th positional arg
    // to PaylinkService.refundPaylink — the SDK picks refund_pre_claim on true.
    expect(paylinkServiceRefund.mock.calls[0]?.[5]).toBe(true)
    unmount()
  })

  it("forwards gracePeriod=false → refund_post_claim selected (expired)", async () => {
    paylinkServiceRefund.mockResolvedValue(buildClaimResult("0xexpired"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "e-1", operationId: "eop-1" },
        stubPaylinkParams() as never,
        false,
        { isCancelled: () => false },
      )
    })

    expect(paylinkServiceRefund.mock.calls[0]?.[5]).toBe(false)
    unmount()
  })

  it("maps an already-nullified revert to the friendly already-claimed message", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("Existing nullifier in the tree"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(
        { queueId: "spent-1", operationId: "sop-1" },
        stubPaylinkParams() as never,
        false,
        { isCancelled: () => false },
      )
    })

    expect(res).toMatchObject({ success: false, error: PAYLINK_ALREADY_SPENT_MESSAGE })
    // Still terminalizes the refund row FAILED (with the friendly message), but
    // never surfaces the raw revert.
    expect(completeTransaction).toHaveBeenCalledWith(
      "spent-1",
      QueueStatus.FAILED,
      undefined,
      PAYLINK_ALREADY_SPENT_MESSAGE,
    )
    unmount()
  })

  it("does NOT map fee/network errors as already-claimed (falls through to FAILED)", async () => {
    paylinkServiceRefund.mockRejectedValue(new Error("network request failed"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(
        { queueId: "net-1", operationId: "nop-1" },
        stubPaylinkParams() as never,
        false,
        { isCancelled: () => false },
      )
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
      res = await result.current.refundPaylink(
        { queueId: "dup-1", operationId: "dop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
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
      res = await result.current.refundPaylink(
        { queueId: "race-2", operationId: "rop-b" },
        params as never,
        false,
        { isCancelled: () => false },
      )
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
      await result.current.refundPaylink(
        { queueId: "ok-1", operationId: "ook-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
    })

    // markTransactionAsRefunded runs after `await result.txPromise` → updates
    // the PAY row (matcher keys on payToEmailSecret + account). Confirms the
    // matcher reaches a direct paylink row.
    expect(updateTransaction).toHaveBeenCalled()
    unmount()
  })

  it("aborted refund (no terminal success) does NOT mark the row refunded", async () => {
    paylinkServiceRefund.mockRejectedValue(makePaylinkPreDispatchAbortError())
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPaylink(
        { queueId: "abort-1", operationId: "aop-1" },
        stubPaylinkParams() as never,
        false,
        { isCancelled: () => false },
      )
    })

    // Pre-flight row lookup may run; marking (updateTransaction) must NOT.
    expect(updateTransaction).not.toHaveBeenCalled()
    unmount()
  })
})

// ===========================================================================
// usePaylink.refundPaylink — bug-fix regressions
//   (i)   in-flight guard marked synchronously BEFORE the pre-flight await
//   (ii)  taggingSecret-absent never mints a dangling PENDING CLAIM_BACK row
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
      await result.current.refundPaylink(
        { queueId: "if-1", operationId: "ifop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
    })

    expect(flagWhenLookupRan).toBe(true)
    // Guard released in finally.
    expect(isRefundInFlight(secret)).toBe(false)
    clearRefundInFlight(secret)
    unmount()
  })

  it("(ii) taggingSecret absent → no dangling PENDING row minted, no SDK call", async () => {
    const params = stubPaylinkParams()
    params.taggingSecret = undefined as never
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPaylink(
        { queueId: "tag-1", operationId: "tagop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
    })

    expect(res).toMatchObject({ success: false, error: "Tagging secret not found" })
    // The pre-submit CLAIM_BACK row is never minted (move-before-mint fix) so
    // it can't dangle PENDING forever.
    expect(recordPreSubmitPaylinkRow).not.toHaveBeenCalled()
    expect(paylinkServiceRefund).not.toHaveBeenCalled()
    // Guard released even on this early return.
    expect(isRefundInFlight(params.secret.toString())).toBe(false)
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
      await result.current.refundPaylink(
        { queueId: "acct-1", operationId: "acctop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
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
      res = await result.current.refundPayment(
        { queueId: "e-spent-1", operationId: "esop-1" },
        stubPaylinkParams() as never,
        false,
        { isCancelled: () => false },
      )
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
      res = await result.current.refundPayment(
        { queueId: "e-dup-1", operationId: "edop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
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
      await result.current.refundPayment(
        { queueId: "e-ok-1", operationId: "eook-1" },
        stubPaylinkParams() as never,
        false,
        { isCancelled: () => false },
      )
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
      await result.current.refundPayment(
        { queueId: "e-if-1", operationId: "e-ifop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
    })

    expect(flagWhenLookupRan).toBe(true)
    expect(isRefundInFlight(secret)).toBe(false)
    clearRefundInFlight(secret)
    unmount()
  })

  it("(ii) taggingSecret absent → no dangling PENDING row minted, no SDK call", async () => {
    const params = stubPaylinkParams()
    params.taggingSecret = undefined as never
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: { success: boolean; error?: string } | undefined
    await act(async () => {
      res = await result.current.refundPayment(
        { queueId: "e-tag-1", operationId: "e-tagop-1" },
        params as never,
        false,
        { isCancelled: () => false },
      )
    })

    expect(res).toMatchObject({ success: false, error: "Tagging secret not found" })
    expect(recordPreSubmitPaylinkRow).not.toHaveBeenCalled()
    expect(paylinkServiceRefund).not.toHaveBeenCalled()
    expect(isRefundInFlight(params.secret.toString())).toBe(false)
    unmount()
  })
})

// ===========================================================================
// usePaylinkEmail.claimPayment — paylink-claim / flavor: "email"
// ===========================================================================
describe("usePaylinkEmail.claimPayment", () => {
  it("writer fires BEFORE claimPaylink with kind=paylink-claim, flavor=email and forwards opts", async () => {
    paylinkServiceClaim.mockResolvedValue(buildClaimResult("0xtxE"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimPayment(
        { queueId: "eq-1", operationId: "eop-1" },
        stubPaylinkParams() as never,
        "jwt-token",
        "google",
        1234n,
        { isCancelled: () => false },
      )
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "eq-1",
      "eop-1",
      expect.objectContaining({
        kind: "paylink-claim",
        action: PaylinkActionEnum.CLAIM,
        flavor: "email",
      }),
    )
    const claimOpts = paylinkServiceClaim.mock.calls[0]?.at(-1)
    expect(claimOpts).toMatchObject({ operationId: "eop-1", kind: "paylink-claim" })
    expect(patchTxHashForQueue).toHaveBeenCalledWith("eq-1", "0xtxE")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "eq-1",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("Pre-dispatch isCancelled() true → CANCELLED + callback, SDK not invoked", async () => {
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimPayment(
        { queueId: "eq-cancel", operationId: "eop-cancel" },
        stubPaylinkParams() as never,
        "jwt",
        "google",
        1n,
        { isCancelled: () => true, onPreDispatchAbortTerminalized },
      )
    })

    expect(paylinkServiceClaim).not.toHaveBeenCalled()
    expect(completeTransaction).toHaveBeenCalledWith(
      "eq-cancel",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("MARKED SDK AbortError → hook writes CANCELLED + callback", async () => {
    paylinkServiceClaim.mockRejectedValue(makePaylinkPreDispatchAbortError())
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimPayment(
        { queueId: "eq-mark", operationId: "eop-mark" },
        stubPaylinkParams() as never,
        "jwt",
        "google",
        1n,
        { isCancelled: () => false, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "eq-mark",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("UNMARKED AbortError (user cancels mid-await) → silent return, no writes (orchestrator owns terminalize)", async () => {
    let cancelled = false
    paylinkServiceClaim.mockImplementation(async () => {
      cancelled = true
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimPayment(
        { queueId: "eq-un", operationId: "eop-un" },
        stubPaylinkParams() as never,
        "jwt",
        "google",
        1n,
        { isCancelled: () => cancelled, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalled()
    expect(onPreDispatchAbortTerminalized).not.toHaveBeenCalled()
    unmount()
  })

  it("Persist error → no FAILED write", async () => {
    paylinkServiceClaim.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimPayment(
        { queueId: "eq-persist", operationId: "eop-persist" },
        stubPaylinkParams() as never,
        "jwt",
        "google",
        1n,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "eq-persist",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })

  it("Non-cancel error → FAILED", async () => {
    paylinkServiceClaim.mockRejectedValue(new Error("boom-email-claim"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimPayment(
        { queueId: "eq-fail", operationId: "eop-fail" },
        stubPaylinkParams() as never,
        "jwt",
        "google",
        1n,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "eq-fail",
      QueueStatus.FAILED,
      undefined,
      "boom-email-claim",
    )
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
      await result.current.claimZkPayment(
        { queueId: "zq-1", operationId: "zop-1" },
        stubPaylinkParams() as never,
        zkProofStub,
        { isCancelled: () => false },
      )
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "zq-1",
      "zop-1",
      expect.objectContaining({
        kind: "paylink-claim",
        action: PaylinkActionEnum.CLAIM,
        flavor: "zk",
      }),
    )
    const claimOpts = paylinkServiceClaim.mock.calls[0]?.at(-1)
    expect(claimOpts).toMatchObject({ operationId: "zop-1", kind: "paylink-claim" })
    expect(patchTxHashForQueue).toHaveBeenCalledWith("zq-1", "0xtxZ")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "zq-1",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("Pre-dispatch isCancelled() true → CANCELLED + callback", async () => {
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimZkPayment(
        { queueId: "zq-cancel", operationId: "zop-cancel" },
        stubPaylinkParams() as never,
        zkProofStub,
        { isCancelled: () => true, onPreDispatchAbortTerminalized },
      )
    })

    expect(paylinkServiceClaim).not.toHaveBeenCalled()
    expect(completeTransaction).toHaveBeenCalledWith(
      "zq-cancel",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("MARKED SDK AbortError → CANCELLED + callback", async () => {
    paylinkServiceClaim.mockRejectedValue(makePaylinkPreDispatchAbortError())
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimZkPayment(
        { queueId: "zq-mark", operationId: "zop-mark" },
        stubPaylinkParams() as never,
        zkProofStub,
        { isCancelled: () => false, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "zq-mark",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("UNMARKED AbortError (user cancels mid-await) → silent (orchestrator owns terminalize)", async () => {
    let cancelled = false
    paylinkServiceClaim.mockImplementation(async () => {
      cancelled = true
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.claimZkPayment(
        { queueId: "zq-un", operationId: "zop-un" },
        stubPaylinkParams() as never,
        zkProofStub,
        { isCancelled: () => cancelled, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalled()
    expect(onPreDispatchAbortTerminalized).not.toHaveBeenCalled()
    unmount()
  })

  it("Persist error → no FAILED", async () => {
    paylinkServiceClaim.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.claimZkPayment(
        { queueId: "zq-persist", operationId: "zop-persist" },
        stubPaylinkParams() as never,
        zkProofStub,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "zq-persist",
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
      await result.current.claimZkPayment(
        { queueId: "zq-fail", operationId: "zop-fail" },
        stubPaylinkParams() as never,
        zkProofStub,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "zq-fail",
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
      await result.current.refundPayment(
        { queueId: "erq-1", operationId: "erop-1" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    expect(recordPreSubmitPaylinkRow).toHaveBeenCalledWith(
      "erq-1",
      "erop-1",
      expect.objectContaining({
        kind: "paylink-refund",
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "email",
      }),
    )
    const refundOpts = paylinkServiceRefund.mock.calls[0]?.at(-1)
    expect(refundOpts).toMatchObject({ operationId: "erop-1", kind: "paylink-refund" })
    expect(patchTxHashForQueue).toHaveBeenCalledWith("erq-1", "0xtxER")
    expect(recordTransaction).not.toHaveBeenCalled()
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "erq-1",
      QueueStatus.SUCCESS,
      expect.anything(),
    )
    unmount()
  })

  it("Pre-dispatch isCancelled() true → CANCELLED + callback", async () => {
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.refundPayment(
        { queueId: "erq-cancel", operationId: "erop-cancel" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => true, onPreDispatchAbortTerminalized },
      )
    })

    expect(paylinkServiceRefund).not.toHaveBeenCalled()
    expect(completeTransaction).toHaveBeenCalledWith(
      "erq-cancel",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("MARKED SDK AbortError → CANCELLED + callback", async () => {
    paylinkServiceRefund.mockRejectedValue(makePaylinkPreDispatchAbortError())
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.refundPayment(
        { queueId: "erq-mark", operationId: "erop-mark" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "erq-mark",
      QueueStatus.CANCELLED,
      undefined,
      "Cancelled by user before submit",
    )
    expect(onPreDispatchAbortTerminalized).toHaveBeenCalledTimes(1)
    unmount()
  })

  it("UNMARKED AbortError (user cancels mid-await) → silent (orchestrator owns terminalize)", async () => {
    let cancelled = false
    paylinkServiceRefund.mockImplementation(async () => {
      cancelled = true
      throw makeAbortError()
    })
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)
    const onPreDispatchAbortTerminalized = vi.fn()

    await act(async () => {
      await result.current.refundPayment(
        { queueId: "erq-un", operationId: "erop-un" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => cancelled, onPreDispatchAbortTerminalized },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalled()
    expect(onPreDispatchAbortTerminalized).not.toHaveBeenCalled()
    unmount()
  })

  it("Persist error → no FAILED", async () => {
    paylinkServiceRefund.mockRejectedValue(
      new SubmittedPendingRecordPersistError("0xpartial", new Error("disk")),
    )
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.refundPayment(
        { queueId: "erq-persist", operationId: "erop-persist" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).not.toHaveBeenCalledWith(
      "erq-persist",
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
      await result.current.refundPayment(
        { queueId: "erq-fail", operationId: "erop-fail" },
        stubPaylinkParams() as never,
        true,
        { isCancelled: () => false },
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "erq-fail",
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
  expect(initParams.until_claimable - initParams.from_claimable).toBe(BigInt(deltaSeconds))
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
      await result.current.createDirectPaylink(
        { queueId: "c-1", operationId: "cop-1" },
        "10",
        7,
        stubAsset() as never,
        undefined,
        300,
      )
    })

    expectWindow(300)
    unmount()
  })

  it("no override → until_claimable == from_claimable + expirationDays*86400 (production path unchanged)", async () => {
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    await act(async () => {
      await result.current.createDirectPaylink(
        { queueId: "c-2", operationId: "cop-2" },
        "10",
        7,
        stubAsset() as never,
      )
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
        await result.current.createDirectPaylink(
          { queueId: "c-bad", operationId: "cop-bad" },
          "10",
          15,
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

// usePaylink.createDirectPaylink — paylink-create / flavor: "direct"
//
// The create path crosses an on-chain submit boundary at
// `const txHash = paylinkParams.txHash` (createPaylinkContract has submitted
// the deploy tx). A throw AFTER that boundary (patch / link-generation) must
// NOT be mis-classified FAILED — it returns `submittedTrackingFailed: true`
// so the row is left for reconciliation. A throw BEFORE the boundary keeps
// the generic FAILED behavior.
// ===========================================================================
describe("usePaylink.createDirectPaylink", () => {
  it("post-submit failure (generatePaymentLink throws) → submittedTrackingFailed, no FAILED write", async () => {
    paylinkServiceComputeHash.mockResolvedValue(fakeFr())
    paylinkServiceCreate.mockResolvedValue(stubCreatedParams("0xsubmitted-direct"))
    paylinkServiceGenerateLink.mockRejectedValue(new Error("link backend down"))
    const { result, unmount } = renderUsePaylink()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createDirectPaylink>> | undefined
    await act(async () => {
      res = await result.current.createDirectPaylink(
        { queueId: "cq-submit", operationId: "cop-submit" },
        "5",
        7,
        createAsset as never,
      )
    })

    expect(res).toMatchObject({
      success: false,
      submittedTrackingFailed: true,
      txHash: "0xsubmitted-direct",
      queueId: "cq-submit",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "cq-submit",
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
      res = await result.current.createDirectPaylink(
        { queueId: "cq-pre", operationId: "cop-pre" },
        "5",
        7,
        createAsset as never,
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "cq-pre",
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
      res = await result.current.createDirectPaylink(
        { queueId: "cq-happy", operationId: "cop-happy" },
        "5",
        7,
        createAsset as never,
      )
    })

    expect(res).toMatchObject({
      success: true,
      txHash: "0xhappy-direct",
      paymentLink: "https://paylink/x",
      queueId: "cq-happy",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "cq-happy",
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
        { queueId: "ce-1", operationId: "ceop-1" },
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
      await result.current.createEmailPaylink(
        { queueId: "ce-2", operationId: "ceop-2" },
        "10",
        7,
        "user@example.com",
        stubAsset() as never,
      )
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
          { queueId: "ce-bad", operationId: "ceop-bad" },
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
    paylinkServiceCreate.mockResolvedValue(stubCreatedParams("0xsubmitted-email"))
    paylinkServiceGenerateLink.mockRejectedValue(new Error("link backend down"))
    const { result, unmount } = renderUsePaylinkEmail()
    await waitForServiceReady(result)

    let res: Awaited<ReturnType<typeof result.current.createEmailPaylink>> | undefined
    await act(async () => {
      res = await result.current.createEmailPaylink(
        { queueId: "ecq-submit", operationId: "ecop-submit" },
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
      queueId: "ecq-submit",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "ecq-submit",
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
        { queueId: "ecq-pre", operationId: "ecop-pre" },
        "5",
        7,
        "alice@example.com",
        createAsset as never,
      )
    })

    expect(completeTransaction).toHaveBeenCalledWith(
      "ecq-pre",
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
        { queueId: "ecq-happy", operationId: "ecop-happy" },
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
      queueId: "ecq-happy",
    })
    expect(completeTransaction).not.toHaveBeenCalledWith(
      "ecq-happy",
      QueueStatus.FAILED,
      expect.anything(),
      expect.anything(),
    )
    unmount()
  })
})
