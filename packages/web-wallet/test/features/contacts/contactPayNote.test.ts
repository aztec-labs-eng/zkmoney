/**
 * The note typed on the pay form must reach its carriers — for a request the XMTP announce +
 * the requests store, for a send the on-chain `Transfer.meta` (via sendTokenSponsored's memo option)
 * and the send's operation, which takes what its row shows before proving and advances in place.
 */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { closeTestSession } from "../../support/page"
import { TxInFlightError, WalletError } from "@obsidion/core/errors"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import catalogCopy from "@obsidion/wallet-features/errorCatalog.copy"
import {
  createPageWallet,
  memoryStore,
  operationRows,
  service,
  type Session,
} from "@obsidion/front-core"
import type { WalletSendOptions } from "../../support/submitBoundary"
import { testWalletDbs } from "../../support/fakeWalletDb"
import { operationRecord, testOperations } from "../../support/operations"

const h = vi.hoisted(() => ({
  requestAdd: undefined as unknown as MockInstance,
  sendTokenSponsored: vi.fn(async (..._args: unknown[]) => ({ txHash: "0xhash", amount: 5n })),
  addEntry: vi.fn(async (_entry: object) => {}),
  addOrMergeContact: vi.fn(async (entry: object) => entry),
  approveAutoAdded: vi.fn(async (_address: string) => undefined),
  removeEntry: vi.fn(async (_identity: object) => {}),
  /** Set to a hash to stand for a send the node has already been handed. */
  survivingHash: undefined as string | undefined,
}))

/** The book the send writes through. */
const contacts = {
  view: memoryStore({ records: [], loaded: true, failed: false }).readonly,
  addEntry: h.addEntry,
  addOrMergeContact: h.addOrMergeContact,
  approveAutoAdded: h.approveAutoAdded,
  removeEntry: h.removeEntry,
} as never

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  nextOperationId: () => "op",
}))
vi.mock("@obsidion/core/constants", async (original) => ({
  ...(await original<object>()),
  QueueStatus: {
    MINING: "mining",
    SUCCESS: "success",
    FAILED: "failed",
    PENDING: "pending",
    CANCELLED: "cancelled",
  },
}))
const contactPay = await import("@obsidion/wallet-features/flows/contacts/contactPay")
const { openTestSession } = await import("../../support/session")
const { assignReads } = await import("../../support/fakeReads")

/** Each request the account's client sent. */
const sent: { peer: string; content: object }[] = []

/** The account's client: every recipient can be messaged, and each request it sends is kept. */
const xmtpClient = {
  canMessage: async (addresses: string[]) => Object.fromEntries(addresses.map((a) => [a, true])),
  sendRequest: async (peer: string, content: object) => {
    sent.push({ peer, content })
    return "m1"
  },
}

/** Where the Registry resolves every tag but "stale". */
const ADDR = "0x" + "1a".repeat(32)

/** The send's submission: `h.survivingHash` stands for a hash the node was handed. */
const reads = {
  trackSubmission: () => ({
    get txHash() {
      return h.survivingHash
    },
    survived: async () => h.survivingHash ?? null,
    stop: () => {},
  }),
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A contact pay with the wallet token's look, over the test's submission. */
const runContactPay = (
  args: DistributiveOmit<Parameters<typeof contactPay.runContactPay>[0], "walletAsset">,
  onStage: Parameters<typeof contactPay.runContactPay>[1],
) =>
  contactPay.runContactPay(
    args.mode === "send" ? { ...args, walletAsset: { logo: "" } } : args,
    onStage,
    reads as never,
  )

/** The Registry's answers: a fresh read finds "stale" on another rollup. */
const registry = {
  resolveTag: async (tag: string, { fresh }: { fresh: boolean }) =>
    !fresh
      ? { status: "resolved" }
      : tag === "stale"
      ? { status: "staleRollup" }
      : { status: "resolved", l2Address: ADDR, xmtpAddress: "0xxmtp" },
}

let session: Session
beforeEach(() => {
  session = openTestSession({
    token,
    account: { makeSpendMetadataResolver: async () => () => {} },
    wallet: { networkId: "0xnet" },
    contractService: {},
    contacts,
    sponsors: { context: async () => ({ subscribe: false, fpcAddress: "0xfpc" } as never) },
    xmtpClient,
  })
  assignReads(session.page.chain, registry)
  h.requestAdd = vi.spyOn(session.requests, "add")
  sent.length = 0
})
afterEach(() => {
  vi.restoreAllMocks()
  closeTestSession()
})
/** The send's operation, its record; `nextOperationId` names every one "op". */
const sendOp = () => operationRecord("op")

const token = {
  fetchTokenInformation: async () => ({
    address: `0x${"33".repeat(32)}`,
    name: "DAI",
    symbol: "DAI",
    decimals: 18,
  }),
  sendTokenSponsored: h.sendTokenSponsored,
}

describe("recipient upgrade check", () => {
  it("refuses a send to a tag still on a retired rollup before anything is written or proven", async () => {
    vi.clearAllMocks()
    await expect(
      runContactPay(
        {
          mode: "send",
          session,
          tag: "stale",
          senderTag: "bob",
          amountDisplay: "5",
        },
        () => {},
      ),
    ).rejects.toMatchObject({ code: "contact.notUpgraded" })
    expect(sendOp()).toBeUndefined()
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
  })
})

describe("request pin", () => {
  // The registry resolves every tag here to ADDR.
  const pay = (requesterPin: string) =>
    runContactPay(
      {
        mode: "send",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        request: { id: "0x" + "0c".repeat(32), source: "link", requesterPin },
      },
      () => {},
    )

  it("refuses a send whose @tag no longer names the pinned account, before anything is written", async () => {
    vi.clearAllMocks()
    await expect(pay("0x1b")).rejects.toMatchObject({ code: "contact.requestMismatch" })
    expect(sendOp()).toBeUndefined()
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
  })

  it("pays when the pin is the first bytes of the @tag's address, as a Receive code's is", async () => {
    vi.clearAllMocks()
    await pay("0x1A")
    expect(h.sendTokenSponsored).toHaveBeenCalledOnce()
  })

  it("checks a whole address as a pin, as the app's Try again sends after a restart", async () => {
    vi.clearAllMocks()
    await expect(pay("0x" + "1a".repeat(31) + "1b")).rejects.toMatchObject({
      code: "contact.requestMismatch",
    })
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
    await pay(ADDR)
    expect(h.sendTokenSponsored).toHaveBeenCalledOnce()
  })
})

describe("contact pay note", () => {
  it("carries a request note onto the announce and the stored row", async () => {
    await runContactPay(
      {
        mode: "request",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        note: "dinner",
        signal: new AbortController().signal,
      },
      () => {},
    )
    expect(sent[0]?.content).toMatchObject({ note: "dinner" })
    expect(h.requestAdd.mock.calls[0][0]).toMatchObject({ note: "dinner" })
  })

  it("stops a request whose screen closes while the client builds: nothing goes and no row is stored", async () => {
    const building = service(
      "xmtpClient",
      { from: [], when: memoryStore(false).readonly, retry: "manual" },
      async () => xmtpClient,
    )
    Object.defineProperty(session, "xmtpClient", { configurable: true, value: building })
    const screen = new AbortController()

    const requested = runContactPay(
      {
        mode: "request",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        signal: screen.signal,
      },
      () => {},
    )
    screen.abort()

    await expect(requested).rejects.toMatchObject({ code: "aborted" })
    expect(sent).toEqual([])
    expect(h.requestAdd).not.toHaveBeenCalled()
  })

  it("stops a request whose screen closes while the account's services build: nothing goes and no row is stored", async () => {
    const building = service(
      "token",
      { from: [], when: memoryStore(false).readonly, retry: "manual" },
      async () => token,
    )
    const waited = vi.spyOn(building, "ready")
    Object.defineProperty(session, "token", { configurable: true, value: building })
    const screen = new AbortController()

    const requested = runContactPay(
      {
        mode: "request",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        signal: screen.signal,
      },
      () => {},
    )
    await vi.waitFor(() => expect(waited).toHaveBeenCalled())
    screen.abort()

    await expect(requested).rejects.toMatchObject({ code: "aborted" })
    expect(sent).toEqual([])
    expect(h.requestAdd).not.toHaveBeenCalled()
  })

  it("asks for the wallet before it waits for the client, so a request goes on a page that never asked", async () => {
    const page = createPageWallet({ contractService: {} as never })
    page.openWallet(async () => ({ networkId: "0xnet", pxe: { stop() {} } } as never))
    const client = service(
      "xmtpClient",
      { from: [page.wallet], retry: "manual" },
      async () => xmtpClient,
    )
    Object.defineProperty(session, "wallet", { configurable: true, value: page.wallet })
    Object.defineProperty(session, "xmtpClient", { configurable: true, value: client })

    const requested = runContactPay(
      {
        mode: "request",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        signal: new AbortController().signal,
      },
      () => {},
    )

    await vi.waitFor(() => expect(sent).toHaveLength(1))
    await requested
    expect(page.walletWanted.get()).toBe(true)
    expect(h.requestAdd).toHaveBeenCalledOnce()
  })

  it("persists a send note in the same write as the transaction row", async () => {
    vi.clearAllMocks()
    let atProof: ReturnType<typeof sendOp>
    h.sendTokenSponsored.mockImplementationOnce(async () => {
      atProof = sendOp()
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay(
      {
        mode: "send",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        note: "dinner",
      },
      () => {},
    )
    // The tag rides the same write, so a send to someone unsaved still reads as them. Written
    // pending, before the proof — the chat needs a bubble to advance while it runs.
    expect(atProof).toMatchObject({
      state: "local",
      kind: "send",
      payload: { memo: "dinner", toTag: "alice" },
    })
    // The note also rides the on-chain meta, with the sender tag.
    expect(h.sendTokenSponsored.mock.calls[0][3]).toMatchObject({
      memo: "dinner",
      senderTag: "bob",
    })
  })

  it("a send fulfilling a request threads its id into the send and flips the local row", async () => {
    vi.clearAllMocks()
    const REQ = "0x" + "0c".repeat(32)
    const sendTokenSponsored = vi.fn(async (..._args: unknown[]) => ({
      txHash: "0xhash",
      amount: 5n,
    }))
    // The open session, with this token in place of the suite's.
    openTestSession({ token: { ...token, sendTokenSponsored } })
    await runContactPay(
      {
        mode: "send",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        request: { id: REQ } as never,
      },
      () => {},
    )
    expect(sendTokenSponsored.mock.calls[0][3]).toMatchObject({ requestId: REQ })
    // The pending row carries the request id so the feed hides the request it pays.
    expect(sendOp()).toMatchObject({ kind: "send", payload: { requestId: REQ } })
  })

  it("saves an unsaved requester before the send row is written, and approves them once it lands", async () => {
    vi.clearAllMocks()
    const order: string[] = []
    // Each step names whether the send's row was written by then.
    const row = () => sendOp()?.kind ?? "no row"
    h.addOrMergeContact.mockImplementationOnce(async (entry) => {
      order.push(`contact, ${row()}`)
      return entry
    })
    h.sendTokenSponsored.mockImplementationOnce(async () => {
      order.push(`send, ${row()}`)
      return { txHash: "0xhash", amount: 5n }
    })
    h.addEntry.mockImplementationOnce(async () => {
      order.push("approval")
    })
    await runContactPay(
      {
        mode: "send",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        request: { id: "0x01" } as never,
        saveUnsavedRequester: true,
      },
      () => {},
    )
    const contact = { name: "alice", address: ADDR, verified: true, tag: "alice" }
    expect(h.addOrMergeContact).toHaveBeenCalledWith({ ...contact, autoAdded: true })
    expect(h.addEntry).toHaveBeenCalledWith(contact)
    expect(order).toEqual(["contact, no row", "send, send", "approval"])
  })
})

describe("an undelivered request", () => {
  it("words it from its code and keeps the transport's text as detail only", async () => {
    vi.spyOn(xmtpClient, "sendRequest").mockRejectedValueOnce(new Error("closed"))
    const failure = await runContactPay(
      {
        mode: "request",
        session,
        tag: "alice",
        senderTag: "bob",
        amountDisplay: "5",
        signal: new AbortController().signal,
      },
      () => {},
    ).catch((e: unknown) => e)
    expect(failure).toMatchObject({ code: "request.undelivered", detail: "closed" })
    expect((failure as WalletError).data).toBeUndefined()
    const words = errorCopy(failure)
    expect(words).toBe(catalogCopy["request.undelivered"])
    expect(words).not.toContain("{")
    expect(h.requestAdd).not.toHaveBeenCalled()
  })
})

it("makes a payee the wallet added a contact once the send lands", async () => {
  vi.clearAllMocks()
  await runContactPay(
    {
      mode: "send",
      session,
      tag: "alice",
      senderTag: "bob",
      amountDisplay: "5",
    },
    () => {},
  )
  expect(h.approveAutoAdded).toHaveBeenCalledWith(ADDR)
  expect(h.addEntry).not.toHaveBeenCalled()
})

describe("approving an unsaved requester", () => {
  const send = {
    mode: "send" as const,
    get session() {
      return session
    },
    tag: "alice",
    senderTag: "bob",
    amountDisplay: "5",
    request: { id: "req-1" },
    saveUnsavedRequester: true,
  }

  it("does not approve them when the send is cancelled before proving", async () => {
    vi.clearAllMocks()
    const cancelled = new WalletError("aborted", "Cancelled")
    await expect(
      runContactPay(send, (stage) => {
        if (stage === "proving") throw cancelled
      }),
    ).rejects.toBe(cancelled)
    expect(h.addOrMergeContact).toHaveBeenCalledWith(expect.objectContaining({ autoAdded: true }))
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
    expect(h.addEntry).not.toHaveBeenCalled()
  })

  it("does not approve them when the send fails", async () => {
    vi.clearAllMocks()
    const rejection = new Error("rejected")
    h.sendTokenSponsored.mockRejectedValueOnce(rejection)
    await expect(runContactPay(send, () => {})).rejects.toBe(rejection)
    expect(h.addEntry).not.toHaveBeenCalled()
  })

  it("does not approve them while the send is unconfirmed", async () => {
    vi.clearAllMocks()
    h.survivingHash = "0xsubmitted"
    try {
      h.sendTokenSponsored.mockRejectedValueOnce(new Error("socket closed"))
      await expect(runContactPay(send, () => {})).rejects.toBeInstanceOf(TxInFlightError)
      expect(h.addEntry).not.toHaveBeenCalled()
    } finally {
      h.survivingHash = undefined
    }
  })

  it("still sends when saving the contact fails", async () => {
    vi.clearAllMocks()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      h.addOrMergeContact.mockRejectedValueOnce(new Error("contacts unavailable"))
      h.addEntry.mockRejectedValueOnce(new Error("contacts unavailable"))
      await expect(runContactPay(send, () => {})).resolves.toEqual({
        txHash: "0xhash",
        contactUnsaved: true,
      })
      expect(h.addEntry).toHaveBeenCalledOnce()
    } finally {
      warn.mockRestore()
    }
  })
})

describe("the row a failed send added", () => {
  const send = {
    mode: "send" as const,
    get session() {
      return session
    },
    tag: "alice",
    senderTag: "bob",
    amountDisplay: "5",
    request: { id: "req-1" },
    saveUnsavedRequester: true,
  }

  it.each([
    [
      "the send fails",
      () => h.sendTokenSponsored.mockRejectedValueOnce(new Error("rejected")),
      true,
    ],
    [
      "the send may still land",
      () => {
        h.survivingHash = "0xsubmitted"
        h.sendTokenSponsored.mockRejectedValueOnce(new Error("socket closed"))
      },
      false,
    ],
    [
      "the row was there before the send",
      () => {
        h.addOrMergeContact.mockImplementationOnce(async (entry) => ({ ...entry }))
        h.sendTokenSponsored.mockRejectedValueOnce(new Error("rejected"))
      },
      false,
    ],
  ])("is removed when %s: %s", async (_case, arrange, removed) => {
    vi.clearAllMocks()
    arrange()
    try {
      await expect(runContactPay(send, () => {})).rejects.toBeDefined()
    } finally {
      h.survivingHash = undefined
    }
    if (removed) expect(h.removeEntry).toHaveBeenCalledWith({ address: ADDR })
    else expect(h.removeEntry).not.toHaveBeenCalled()
  })

  it("is removed when the passkey prompt is closed before proving", async () => {
    vi.clearAllMocks()
    await expect(
      runContactPay(send, (stage) => {
        if (stage === "proving") throw new WalletError("aborted", "Cancelled")
      }),
    ).rejects.toThrow("Cancelled")
    expect(h.removeEntry).toHaveBeenCalledWith({ address: ADDR })
  })
})

describe("contact send cancellation and failure identity", () => {
  const send = {
    mode: "send" as const,
    get session() {
      return session
    },
    tag: "alice",
    senderTag: "bob",
    amountDisplay: "5",
  }

  it("an early Cancel exits before allocating or failing a transaction row", async () => {
    vi.clearAllMocks()
    const cancelled = new Error("cancelled at the stage boundary")
    await expect(
      runContactPay(send, (stage) => {
        if (stage === "proving") throw cancelled
      }),
    ).rejects.toBe(cancelled)
    expect(sendOp()).toBeUndefined()
    expect(h.sendTokenSponsored).not.toHaveBeenCalled()
  })

  it("a later service rejection fails only the row keyed by its operation id", async () => {
    vi.clearAllMocks()
    const rejection = new Error("passkey rejected")
    h.sendTokenSponsored.mockRejectedValueOnce(rejection)
    await expect(runContactPay(send, () => {})).rejects.toBe(rejection)
    expect(h.sendTokenSponsored.mock.calls[0][3]).toMatchObject({ operationId: "op" })
    // Failed before its proof: kept as the send's history, with no notification.
    expect(sendOp()).toMatchObject({ kind: "send", state: "failed", failure: { code: "unknown" } })
    expect(sendOp()?.readAt).toBeDefined()
    expect(operationRows(testOperations().view.get()).records).toEqual([
      expect.objectContaining({ id: "op", status: "failed", failure: { code: "tx.failed" } }),
    ])
  })

  it("holds the send's hash on its row when the node takes it", async () => {
    vi.clearAllMocks()
    let heldAtNode: string | undefined
    h.sendTokenSponsored.mockImplementationOnce(async (...args: unknown[]) => {
      await (args[3] as WalletSendOptions).onTxHash?.("0xhash", { expiresAtMs: 0 })
      heldAtNode = sendOp()?.state === "sent" ? sendOp()?.txHash : undefined
      return { txHash: "0xhash", amount: 5n }
    })
    await runContactPay(send, () => {})
    expect(heldAtNode).toBe("0xhash")
    expect(sendOp()).toMatchObject({ state: "settled", txHash: "0xhash" })
  })

  it("sends nothing, and fails the row, when the hash cannot be saved", async () => {
    vi.clearAllMocks()
    testWalletDbs().onApply = (_version, written) => {
      if (written.some(([key, value]) => key.endsWith("/op") && value?.includes('"state":"sent"')))
        throw new Error("quota exceeded")
    }
    const node = vi.fn()
    h.sendTokenSponsored.mockImplementationOnce(async (...args: unknown[]) => {
      await (args[3] as WalletSendOptions).onTxHash?.("0xhash", { expiresAtMs: 0 })
      node()
      return { txHash: "0xhash", amount: 5n }
    })
    const err = await runContactPay(send, () => {})
      .catch((e: unknown) => e)
      .finally(() => (testWalletDbs().onApply = undefined))
    expect(err).toMatchObject({ message: "quota exceeded" })
    expect(err).not.toBeInstanceOf(TxInFlightError)
    expect(node).not.toHaveBeenCalled()
    expect(sendOp()).toMatchObject({ state: "failed" })
    expect(sendOp()?.txHash).toBeUndefined()
  })

  // ULT-876: the wallet emits the submit boundary before handing the tx to the node, so a
  // rejection after it — a throttled timer, a dropped socket — is not evidence the send failed.
  // Failing the row here is what told a user to pay twice.
  it("a rejection after the tx reached the node leaves the row alone", async () => {
    vi.clearAllMocks()
    h.survivingHash = "0xsubmitted"
    try {
      const rejection = new Error("socket closed while waiting for the mine")
      h.sendTokenSponsored.mockRejectedValueOnce(rejection)
      const thrown = await runContactPay(send, () => {}).catch((e: unknown) => e)
      expect(thrown).toBeInstanceOf(TxInFlightError)
      expect(thrown).toMatchObject({ txHash: "0xsubmitted", message: rejection.message })
      // Neither failed nor dropped: the chain settles it.
      expect(sendOp()).toMatchObject({ state: "sent", txHash: "0xsubmitted" })
    } finally {
      h.survivingHash = undefined
    }
  })

  it("a closed passkey prompt drops the pending row instead of failing it", async () => {
    vi.clearAllMocks()
    const closed = new DOMException(
      "The operation either timed out or was not allowed.",
      "NotAllowedError",
    )
    let written: string | undefined
    h.sendTokenSponsored.mockImplementationOnce(async () => {
      written = sendOp()?.kind
      throw closed
    })
    await expect(runContactPay(send, () => {})).rejects.toBe(closed)
    expect(written).toBe("send")
    expect(sendOp()).toBeUndefined()
  })
})
