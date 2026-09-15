/**
 * Paylink activity-row storage: the sponsored create/claim/refund flows write the same
 * PaylinkTransaction rows as mobile (pending row → txHash/paylink patch → terminal status), and
 * those rows surface in the activity view. The flows run through the real runner over in-memory
 * storage; the sponsored `PaylinkService` calls are stubs that assert the operation they run under.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { PaylinkActionEnum, currentOperation } from "@obsidion/sdk"
import { provingProgress } from "@obsidion/proving-progress"

const TX_HASH = `0x${"ab".repeat(32)}`
const CLAIM_HASH = `0x${"cd".repeat(32)}`
const REFUND_HASH = `0x${"ef".repeat(32)}`
const ACCOUNT = `0x${"22".repeat(32)}`
const TOKEN_ADDR = `0x${"33".repeat(32)}`
const SECRET = `0x${"44".repeat(32)}`
const FALLBACK = `0x${"55".repeat(32)}`

const h = vi.hoisted(() => {
  const field = (hex: string) => ({ toString: () => hex, toBuffer: () => new Uint8Array(32) })
  return {
    field,
    create: vi.fn(),
    claim: vi.fn(),
    refund: vi.fn(),
    // Sized in the network token's 18 decimals, the unit the claim row is read in.
    syncNote: vi.fn(async () => ({ amount: 25n * 10n ** 18n })),
    readDepositMeta: vi.fn(async () => ({})),
    refuel: vi.fn(),
    // The fragment under test: its flavor picks the escrow class the decoder answers.
    flavor: "direct" as "direct" | "email",
  }
})

vi.mock("@obsidion/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@obsidion/sdk")>()
  return {
    ...actual,
    PaylinkService: class {
      createSponsoredPaylink = h.create
      claimSponsoredPaylink = h.claim
      refundSponsoredPaylink = h.refund
      sync_note = h.syncNote
      readDepositMeta = h.readDepositMeta
    },
    encodePaylinkInline: () => "frag",
    decodePaylinkInline: () => ({
      paylinkType:
        h.flavor === "email"
          ? actual.DEFAULT_CONTRACTS.paylinkEmail
          : actual.DEFAULT_CONTRACTS.paylinkDirect,
      secret: h.field(`0x${"44".repeat(32)}`),
    }),
  }
})
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => ({}) }),
}))
vi.mock("../src/features/paylink/chainTime", () => ({ latestChainSeconds: async () => 1_000 }))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: h.refuel }))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ subscribe: false, fpcAddress: {}, fpcArtifact: {} }),
  claimSponsorRail: async () => ({ sponsor: {} }),
  noteSubscribed: vi.fn(),
}))

const { TransactionStorage, TxLifecycleService } = await import("@obsidion/front-core")
const { creatorLinkAction } = await import("../src/features/paylink/creatorLinkActions")
const { claimSponsoredLink, createSponsoredLink, recoverSponsoredLink } = await import(
  "../src/features/paylink/sponsoredPaylink"
)
type SponsoredPaylinkDeps = import("../src/features/paylink/sponsoredPaylink").SponsoredPaylinkDeps
const { buildActivityRows } = await import("../src/ui/screens/activityView")

type PaylinkRow = import("@obsidion/front-core").PaylinkTransaction & {
  detailedStatus?: string
  error?: string
}

function memStorage() {
  const m = new Map<string, string>()
  return {
    getItem: async (k: string) => m.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      m.set(k, v)
    },
    removeItem: async (k: string) => {
      m.delete(k)
    },
    clear: async () => {
      m.clear()
    },
  }
}

const rows = async () => (await TransactionStorage.get().getTransactions()) as PaylinkRow[]

const deps = {
  wallet: { node: {} },
  account: { getAddress: () => ({ toString: () => ACCOUNT }) },
  tokenService: {
    tokenAddress: {},
    tokenAddressOrNull: { toString: () => TOKEN_ADDR },
    fetchTokenInformation: async () => ({
      address: TOKEN_ADDR,
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
    }),
  },
  contractService: {
    getContractAddress: async () => ({}),
    registerContractWithName: async () => {},
  },
  teeSigner: {},
  rollupAddress: "",
} as unknown as SponsoredPaylinkDeps

const emptyDirectory = {
  contacts: [],
  lookup: () => undefined,
  lookupByAddress: () => undefined,
}

const PREPARED = { secret: h.field(SECRET), fallbackSecret: h.field(FALLBACK) }

/** Every stub records whether it ran under the operation that keys the row. */
const seenOperations: Array<{ passed: string | undefined; live: string | undefined }> = []
const underLiveOperation = (opts: { operationId?: string }) =>
  seenOperations.push({ passed: opts.operationId, live: currentOperation()?.operationId })

const createLink = (onStage?: (s: string) => void, email?: string) =>
  createSponsoredLink(deps, "25", onStage, { email })

beforeEach(async () => {
  vi.clearAllMocks()
  seenOperations.length = 0
  h.flavor = "direct"
  h.create.mockImplementation(async (_init, _sponsor, opts) => {
    underLiveOperation(opts)
    await opts.onPrepared(PREPARED)
    return { ...PREPARED, txHash: TX_HASH }
  })
  h.claim.mockImplementation(async (_params, _sponsor, opts) => {
    underLiveOperation(opts)
    return CLAIM_HASH
  })
  h.refund.mockImplementation(async (_params, _sponsor, opts) => {
    underLiveOperation(opts)
    return REFUND_HASH
  })
  provingProgress.clearOperationContext()
  TxLifecycleService.reset()
  ;(TransactionStorage as unknown as { instance: unknown }).instance = null
  const storage = memStorage()
  await storage.setItem("obsidion_transactions", "[]")
  TransactionStorage.get(storage)
})

describe("paylink activity rows", () => {
  it("create: pending row under one operation → success row with hash + link, visible in the activity view", async () => {
    let pending: PaylinkRow | undefined
    h.create.mockImplementation(async (_init, _sponsor, opts) => {
      underLiveOperation(opts)
      ;[pending] = await rows()
      await opts.onPrepared(PREPARED)
      return { ...PREPARED, txHash: TX_HASH }
    })

    const link = await createLink()

    expect(pending).toMatchObject({
      status: "pending",
      emailPaymentAction: PaylinkActionEnum.PAY,
      flavor: "direct",
      kind: "paylink-create",
      obsidionAccountAddress: ACCOUNT,
      txHash: "",
    })
    expect(pending?.token?.amount).toBe(25)
    expect(pending?.operationId).toBe(seenOperations[0].passed)
    expect(seenOperations).toEqual([{ passed: expect.any(String), live: seenOperations[0].passed }])
    expect(link.txHash).toBe(TX_HASH)

    const [row] = await rows()
    expect(row.status).toBe("success")
    expect(row.txHash).toBe(TX_HASH)
    expect(row.paylink).toBe(link.url)
    expect(row.payToEmailSecret).toBe(SECRET)
    expect(row.untilClaimable).toBeGreaterThan(1_000)
    expect(h.refuel).toHaveBeenCalledTimes(1)
    expect(currentOperation()).toBeUndefined()

    const [view] = buildActivityRows([row], emptyDirectory)
    expect(view.counterparty).toBe("Sent via paylink")
    expect(view.amount).toBe("-$25.00")
  })

  it("create (email flavor): row carries flavor 'email' and the locked recipient", async () => {
    await createLink(undefined, "friend@example.com")
    const [row] = await rows()
    expect(row.flavor).toBe("email")
    expect(row.to).toBe("friend@example.com")
    expect(row.operationId).toBe(seenOperations[0].passed)
  })

  it("claim: success row under its own operation, and the creator's PAY row flips to claimed", async () => {
    await createLink()
    h.readDepositMeta.mockResolvedValueOnce({ memo: "thanks" })
    const txHash = await claimSponsoredLink(deps, "frag")
    expect(txHash).toBe(CLAIM_HASH)
    expect(seenOperations[1].live).toBe(seenOperations[1].passed)
    expect(seenOperations[1].passed).not.toBe(seenOperations[0].passed)

    const all = await rows()
    const claim = all.find((r) => r.emailPaymentAction === PaylinkActionEnum.CLAIM)!
    const create = all.find((r) => r.emailPaymentAction === PaylinkActionEnum.PAY)!
    expect(claim.status).toBe("success")
    expect(claim.operationId).toBe(seenOperations[1].passed)
    expect(claim.txHash).toBe(CLAIM_HASH)
    expect(claim.kind).toBe("paylink-claim")
    expect(claim.token?.amount).toBe(25)
    // The creator's memo lands on the row before the runner completes it.
    expect(claim.memo).toBe("thanks")
    expect(create.isClaimed).toBe(true)
    expect(create.paylink).toBeUndefined()

    const [view] = buildActivityRows([claim], emptyDirectory)
    expect(view.counterparty).toBe("Received via paylink")
    expect(view.amount).toBe("+$25.00")
  })

  it("create: a landed link or a row that fail to save never fail the create", async () => {
    const patch = vi
      .spyOn(TxLifecycleService.getInstance(), "patchPaylinkSynthRow")
      .mockImplementation(async (_queueId, fields) => {
        // The prepared link saves; the landed link after funding does not.
        if ((fields as { paylink?: string }).paylink && patch.mock.calls.length > 1) {
          throw new Error("disk full")
        }
      })
    const completion = vi
      .spyOn(TransactionStorage.get(), "updateTransactionCompletion")
      .mockRejectedValueOnce(new Error("disk full"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const link = await createLink()

    expect(link.txHash).toBe(TX_HASH)
    expect(completion).toHaveBeenCalled()
    expect(h.refuel).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it("claim: a memo that fails to save never fails the claim", async () => {
    await createLink()
    h.readDepositMeta.mockResolvedValueOnce({ memo: "thanks" })
    vi.spyOn(TxLifecycleService.getInstance(), "patchPaylinkSynthRow").mockRejectedValueOnce(
      new Error("disk full"),
    )
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    await expect(claimSponsoredLink(deps, "frag")).resolves.toBe(CLAIM_HASH)

    const claim = (await rows()).find((r) => r.emailPaymentAction === PaylinkActionEnum.CLAIM)!
    expect(claim).toMatchObject({ status: "success", txHash: CLAIM_HASH })
    expect(claim.memo).toBeUndefined()
    expect(warn).toHaveBeenCalledWith("paylink claim memo not saved:", expect.any(Error))
    warn.mockRestore()
  })

  it.each([
    ["reclaim", "email"],
    ["cancel", "direct"],
  ] as const)(
    "%s: the refund folds into the creator's PAY row, which carries both hashes",
    async (_label, flavor) => {
      h.flavor = flavor
      await createLink(undefined, flavor === "email" ? "friend@example.com" : undefined)
      await recoverSponsoredLink(deps, "frag")

      const all = await rows()
      const back = all.find((r) => r.emailPaymentAction === PaylinkActionEnum.CLAIM_BACK)!
      const create = all.find((r) => r.emailPaymentAction === PaylinkActionEnum.PAY)!
      expect(back.status).toBe("success")
      expect(back.txHash).toBe(REFUND_HASH)
      expect(back.kind).toBe("paylink-refund")
      expect(create.isRefunded).toBe(true)
      // Scrubbed with the refund: the link can never be claimed again.
      expect(create.paylink).toBeUndefined()

      // The refund transaction is readable off the create row, which is the only row left.
      expect(create.refundTxHash).toBe(REFUND_HASH)

      // The escrow left and came back, so the round trip is one row, not two.
      expect(buildActivityRows([back], emptyDirectory)).toHaveLength(0)
      // And the create row's own status pill follows its flag, so no CTA survives.
      const [createView] = buildActivityRows([create], emptyDirectory)
      expect(createView.paylinkStatus).toBe("refunded")
      expect(createView.statusLabel).toBe("Refunded")
      expect(createView.refundTxHash).toBe(REFUND_HASH)
      expect(
        creatorLinkAction(createView.paylinkRow!, {
          nowSec: 9999,
          liveStatus: "refunded",
          account: ACCOUNT,
        }),
      ).toBeNull()
    },
  )

  it("failure terminalizes the row as failed", async () => {
    h.create.mockRejectedValueOnce(new Error("prove failed"))
    await expect(createLink()).rejects.toThrow("prove failed")
    const [row] = await rows()
    expect(row).toMatchObject({ status: "failed", error: "prove failed" })
    expect(h.refuel).not.toHaveBeenCalled()
  })

  it("a Cancelled sentinel thrown at the proving stage removes the pending row", async () => {
    await expect(
      createLink((stage) => {
        if (stage === "proving") throw new Error("Cancelled")
      }),
    ).rejects.toThrow("Cancelled")
    expect(await rows()).toHaveLength(0)
    expect(h.create).not.toHaveBeenCalled()
    expect(h.refuel).not.toHaveBeenCalled()
    expect(currentOperation()).toBeUndefined()
  })

  it.each(["NotAllowedError", "AbortError"])(
    "%s removes only the cancelled paylink row",
    async (name) => {
      await createLink()
      h.claim.mockRejectedValueOnce(new DOMException("Prompt closed", name))
      await expect(claimSponsoredLink(deps, "frag")).rejects.toThrow("Prompt closed")
      const all = await rows()
      expect(all).toHaveLength(1)
      expect(all[0].emailPaymentAction).toBe(PaylinkActionEnum.PAY)
    },
  )

  it("does not remove or scrub a paylink whose funding tx the node accepted", async () => {
    h.create.mockImplementation(async (_init, _sponsor, opts) => {
      await opts.onPrepared(PREPARED)
      currentOperation()!.submittedTxHash = TX_HASH
      throw new DOMException("Aborted", "AbortError")
    })
    await expect(createLink()).rejects.toThrow("Aborted")
    const [row] = await rows()
    expect(row).toMatchObject({ status: "failed", txHash: TX_HASH })
    expect(row.paylink).toContain("frag")
    expect(row.payToEmailSecret).toBe(SECRET)
  })
})
