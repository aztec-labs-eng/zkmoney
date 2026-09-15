/**
 * The note typed on the pay form must reach its carriers — for a request the XMTP announce +
 * RequestStorage, for a send the on-chain `Transfer.meta` (via sendTokenSponsored's memo option)
 * and the TransactionStorage row the rail writes before proving and advances in place. The send
 * runs through the real runner over in-memory storage; only the sponsored call is a stub.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { QueueStatus } from "@obsidion/core/constants"
import { cancelOperation, currentOperation, nextOperationId } from "@obsidion/sdk"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"

const h = vi.hoisted(() => ({
  announce: vi.fn(async (_input: object) => ({ status: "sent", messageId: "m1" })),
  requestAdd: vi.fn(async (_row: object) => {}),
  sendTokenSponsored: vi.fn(async (..._args: unknown[]) => ({ txHash: "0xhash", amount: 5n })),
  markRequestPaidById: vi.fn(async (_id: string, _txHash: string) => true),
  addEntry: vi.fn(async (_entry: object) => {}),
  refuel: vi.fn(),
}))

vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  RequestBroadcaster: class {
    announce = h.announce
  },
  RequestStorage: { get: () => ({ add: h.requestAdd }) },
  ContactStorage: { get: () => ({ addEntry: h.addEntry }) },
  getActiveNetworkId: () => "0xrollup",
  resolveAssetConstants: () => ({ DAI: { logo: "", price: 1 } }),
}))
vi.mock("@aztec/stdlib/aztec-address", () => ({
  AztecAddress: { fromStringUnsafe: (s: string) => s },
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/xmtp/xmtpLifecycle", () => ({
  getXmtpSender: () => ({}),
  getXmtpUiState: () => ({}),
  xmtpUnavailableMessage: () => "unavailable",
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: h.refuel }))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ subscribe: false }),
  noteSubscribed: () => {},
}))
vi.mock("../src/features/contacts/registryResolution", () => ({
  resolveTagForCommit: async () => ({
    status: "resolved",
    l2Address: "0xabc",
    xmtpAddress: "0xxmtp",
  }),
}))
vi.mock("../src/features/contacts/requestActions", () => ({
  markRequestPaidById: h.markRequestPaidById,
}))

const { SUBMITTED_UNCONFIRMED_ERROR, TransactionStorage, TxLifecycleService } = await import(
  "@obsidion/front-core"
)
type TokenTransaction = import("@obsidion/front-core").TokenTransaction
const { runContactPay } = await import("../src/features/contacts/contactPay")

type Row = { queueId?: string; status: string; detailedStatus?: string; txHash?: string } & Record<
  string,
  unknown
>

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

const rows = async () => (await TransactionStorage.get().getTransactions()) as unknown as Row[]
const tick = () => new Promise((r) => setTimeout(r, 0))
let storage: ReturnType<typeof memStorage>

const token = {
  fetchTokenInformation: async () => ({
    address: "0xtoken",
    name: "zkUSD",
    symbol: "zkUSD",
    decimals: 18,
  }),
  sendTokenSponsored: h.sendTokenSponsored,
}

const send = {
  mode: "send" as const,
  deps: {
    tokenService: token as never,
    account: { makeSpendMetadataResolver: async () => () => {} } as never,
    wallet: {} as never,
    contractService: {} as never,
  },
  tag: "alice",
  senderTag: "bob",
  amountDisplay: "5",
}

beforeEach(async () => {
  vi.clearAllMocks()
  h.sendTokenSponsored.mockImplementation(async () => ({ txHash: "0xhash", amount: 5n }))
  provingProgress.clearOperationContext()
  TxLifecycleService.reset()
  ;(TransactionStorage as unknown as { instance: unknown }).instance = null
  storage = memStorage()
  await storage.setItem("obsidion_transactions", "[]")
  TransactionStorage.get(storage)
})

describe("contact pay note", () => {
  it("carries a request note onto the announce and the stored row", async () => {
    await runContactPay(
      {
        mode: "request",
        deps: { tokenService: token as never },
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        note: "dinner",
      },
      () => {},
    )
    expect(h.announce.mock.calls[0][0]).toMatchObject({ note: "dinner" })
    expect(h.requestAdd.mock.calls[0][0]).toMatchObject({ note: "dinner" })
  })

  it("persists a send note on the pending row, written before the proof", async () => {
    let duringSend: Row | undefined
    h.sendTokenSponsored.mockImplementation(async () => {
      ;[duringSend] = await rows()
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay({ ...send, note: "dinner" }, () => {})

    // Written pending, before the proof — the chat needs a bubble to advance while it runs.
    expect(duringSend).toMatchObject({ status: "pending", memo: "dinner", txHash: "" })
    const [after] = await rows()
    expect(after).toMatchObject({ status: "success", txHash: "0xhash", memo: "dinner" })
    // The note also rides the on-chain meta, with the sender tag.
    expect(h.sendTokenSponsored.mock.calls[0][3]).toMatchObject({
      memo: "dinner",
      senderTag: "bob",
    })
  })

  it("a send fulfilling a request threads its id into the send and flips the local row", async () => {
    const REQ = "0x" + "0c".repeat(32)
    let duringSend: Row | undefined
    h.sendTokenSponsored.mockImplementation(async () => {
      ;[duringSend] = await rows()
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay({ ...send, request: { id: REQ } as never }, () => {})

    expect(h.sendTokenSponsored.mock.calls[0][3]).toMatchObject({ requestId: REQ })
    await vi.waitFor(() => expect(h.markRequestPaidById).toHaveBeenCalledWith(REQ, "0xhash"))
    // The pending row carries the request id so the feed hides the request it pays.
    expect(duringSend?.requestId).toBe(REQ)
  })

  it("saves an unsaved requester as a contact before the send row is written", async () => {
    let rowsAtContactSave = -1
    h.addEntry.mockImplementationOnce(async () => {
      rowsAtContactSave = (await rows()).length
    })
    await runContactPay(
      { ...send, request: { id: "0x01" } as never, saveUnsavedRequester: true },
      () => {},
    )
    expect(h.addEntry).toHaveBeenCalledWith({
      name: "alice",
      address: "0xabc",
      verified: true,
      tag: "alice",
    })
    expect(rowsAtContactSave).toBe(0)
    expect(await rows()).toHaveLength(1)
  })
})

describe("paying a request twice", () => {
  const REQ = "0x" + "0d".repeat(32)

  /** A send for REQ already in storage, as the runner or the reorg monitor left it. */
  async function earlierSend(fields: { status: "pending" | "success" | "failed"; error?: string }) {
    const store = TransactionStorage.get()
    await store.addTokenTransaction(
      "send",
      { ...(await token.fetchTokenInformation()), logo: "", price: 1, amount: 5 },
      "pending",
      undefined,
      "0xabc",
      "earlier-queue",
    )
    await store.updateTransaction(
      (tx) => tx.queueId === "earlier-queue",
      (tx) => {
        const row = tx as TokenTransaction
        row.requestId = REQ
        row.status = fields.status
        row.error = fields.error
      },
    )
  }

  it("refuses a request whose earlier send may have been sent, before any row or proof", async () => {
    await earlierSend({ status: "failed", error: SUBMITTED_UNCONFIRMED_ERROR })
    await expect(
      runContactPay({ ...send, request: { id: REQ } as never }, () => {}),
    ).rejects.toThrow("already has a payment")
    expect(await rows()).toHaveLength(1)
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
  })

  it("refuses a request whose earlier send landed, even from a fresh storage load", async () => {
    await earlierSend({ status: "success" })
    ;(TransactionStorage as unknown as { instance: unknown }).instance = null
    TransactionStorage.get(storage)
    const sameIdOtherCase = "0x" + "0D".repeat(32)
    await expect(
      runContactPay({ ...send, request: { id: sameIdOtherCase } as never }, () => {}),
    ).rejects.toThrow("already has a payment")
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
  })

  it("pays a request whose earlier send failed for another reason", async () => {
    await earlierSend({ status: "failed", error: "Balance too low" })
    await runContactPay({ ...send, request: { id: REQ } as never }, () => {})
    expect(h.sendTokenSponsored).toHaveBeenCalledTimes(1)
  })
})

describe("contact send row lifecycle", () => {
  it("the sponsored call runs under the operation that keys the row", async () => {
    let seen: { opt?: string; live?: string; row?: string } = {}
    h.sendTokenSponsored.mockImplementation(async (...args: unknown[]) => {
      const opts = args[3] as { operationId: string }
      const [row] = await rows()
      seen = {
        opt: opts.operationId,
        live: currentOperation()?.operationId,
        row: row.operationId as string,
      }
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay(send, () => {})
    expect(seen.opt).toBeDefined()
    expect(seen.live).toBe(seen.opt)
    expect(seen.row).toBe(seen.opt)
    expect(currentOperation()).toBeUndefined()
  })

  it("stamps the hash and MINING when the wallet reaches Mining, then SUCCESS", async () => {
    let atMining: Row | undefined
    h.sendTokenSponsored.mockImplementation(async (...args: unknown[]) => {
      const { operationId } = args[3] as { operationId: string }
      provingProgress.emitStageStart(ProvingStage.Mining, operationId, "0xhash")
      currentOperation()!.submittedTxHash = "0xhash"
      await tick()
      ;[atMining] = await rows()
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay(send, () => {})

    expect(atMining).toMatchObject({ detailedStatus: QueueStatus.MINING, txHash: "0xhash" })
    const [after] = await rows()
    expect(after).toMatchObject({
      status: "success",
      detailedStatus: QueueStatus.SUCCESS,
      txHash: "0xhash",
    })
    expect(h.refuel).toHaveBeenCalledTimes(1)
  })

  it("a receipt failure after the node accepted the tx fails the row and keeps its hash", async () => {
    const rejection = new Error("Tx dropped")
    h.sendTokenSponsored.mockImplementation(async (...args: unknown[]) => {
      const { operationId } = args[3] as { operationId: string }
      provingProgress.emitStageStart(ProvingStage.Mining, operationId, "0xhash")
      currentOperation()!.submittedTxHash = "0xhash"
      throw rejection
    })
    await expect(runContactPay(send, () => {})).rejects.toBe(rejection)

    const [row] = await rows()
    expect(row).toMatchObject({
      status: "failed",
      detailedStatus: QueueStatus.FAILED,
      txHash: "0xhash",
      error: "Tx dropped",
    })
    expect(h.refuel).not.toHaveBeenCalled()
  })

  it("a node rejection after Mining fails the row and keeps the stamped hash", async () => {
    const rejection = new Error("Tx rejected by node")
    h.sendTokenSponsored.mockImplementation(async (...args: unknown[]) => {
      const { operationId } = args[3] as { operationId: string }
      provingProgress.emitStageStart(ProvingStage.Mining, operationId, "0xhash")
      await tick()
      throw rejection
    })
    await expect(runContactPay(send, () => {})).rejects.toBe(rejection)

    const [row] = await rows()
    expect(row).toMatchObject({
      status: "failed",
      detailedStatus: QueueStatus.FAILED,
      txHash: "0xhash",
      error: "Tx rejected by node",
    })
    expect(h.refuel).not.toHaveBeenCalled()
  })

  it("a live operation refuses the send before any row is written", async () => {
    provingProgress.registerOperationContext({
      abortController: new AbortController(),
      operationId: "other-flow",
      kind: "send",
      submitStarted: false,
    })
    await expect(runContactPay(send, () => {})).rejects.toMatchObject({
      name: "LocalProvingInFlight",
    })
    expect(await rows()).toHaveLength(0)
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
    expect(currentOperation()?.operationId).toBe("other-flow")
  })

  it("the sponsored call runs under the id the screen gave", async () => {
    const operationId = nextOperationId("send")
    let passed: string | undefined
    h.sendTokenSponsored.mockImplementation(async (...args: unknown[]) => {
      passed = (args[3] as { operationId: string }).operationId
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay({ ...send, operationId }, () => {})
    expect(passed).toBe(operationId)
    expect((await rows())[0]).toMatchObject({ operationId, status: "success" })
  })

  it("a cancel for the send's id before the runner opens leaves no row and never signs", async () => {
    const operationId = nextOperationId("send")
    let answer: string | undefined
    await expect(
      runContactPay({ ...send, operationId }, (stage) => {
        if (stage === "resolving") answer = cancelOperation(operationId)
      }),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(answer).toBe("aborted")
    expect(await rows()).toHaveLength(0)
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
    expect(h.refuel).not.toHaveBeenCalled()
  })

  it("with the screen's id, a send that may have been sent is kept unconfirmed, not retryable", async () => {
    const hash = `0x${"0a".repeat(32)}`
    const operationId = nextOperationId("send")
    const getTxReceipt = vi.fn(async () => ({ status: "dropped" }))
    h.sendTokenSponsored.mockImplementation(async () => {
      currentOperation()!.submittedTxHash = hash
      throw new Error("Tx dropped")
    })
    const wallet = { node: { getTxReceipt } } as never
    await expect(
      runContactPay({ ...send, deps: { ...send.deps, wallet }, operationId }, () => {}),
    ).rejects.toMatchObject({ name: "SubmittedTxError", txHash: hash })

    expect(getTxReceipt).toHaveBeenCalledTimes(1)
    const [row] = await rows()
    expect(row).toMatchObject({
      status: "failed",
      txHash: hash,
      error: SUBMITTED_UNCONFIRMED_ERROR,
    })
  })

  it("an early Cancel exits before allocating or failing a transaction row", async () => {
    const cancelled = new Error("cancelled at the stage boundary")
    await expect(
      runContactPay(send, (stage) => {
        if (stage === "proving") throw cancelled
      }),
    ).rejects.toBe(cancelled)
    expect(await rows()).toHaveLength(0)
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
  })

  it("a service rejection fails only its own row, with the message readable from storage", async () => {
    const store = TransactionStorage.get()
    await store.addTokenTransaction(
      "send",
      { ...(await token.fetchTokenInformation()), logo: "", price: 1, amount: 1 },
      "pending",
      undefined,
      "0xother",
      "unrelated-queue",
    )
    const rejection = new Error("passkey rejected")
    h.sendTokenSponsored.mockRejectedValueOnce(rejection)
    await expect(runContactPay(send, () => {})).rejects.toBe(rejection)

    const all = await rows()
    expect(all).toHaveLength(2)
    const failed = all.find((r) => r.status === "failed")
    expect(failed).toMatchObject({
      detailedStatus: QueueStatus.FAILED,
      error: rejection.message,
      txHash: "",
    })
    expect(all.find((r) => r.queueId === "unrelated-queue")?.status).toBe("pending")
  })

  it("a closed passkey prompt drops the pending row instead of failing it", async () => {
    const store = TransactionStorage.get()
    await store.addTokenTransaction(
      "send",
      { ...(await token.fetchTokenInformation()), logo: "", price: 1, amount: 1 },
      "pending",
      undefined,
      "0xother",
      "unrelated-queue",
    )
    const closed = new DOMException(
      "The operation either timed out or was not allowed.",
      "NotAllowedError",
    )
    h.sendTokenSponsored.mockRejectedValueOnce(closed)
    await expect(runContactPay(send, () => {})).rejects.toBe(closed)

    const all = await rows()
    expect(all.map((r) => r.queueId)).toEqual(["unrelated-queue"])
    expect(currentOperation()).toBeUndefined()
  })
})
