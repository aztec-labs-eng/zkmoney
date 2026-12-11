/**
 * One path for every user transaction: an operation is tab-bound until its flow's record holds the
 * hash, and the flow's ending settles, fails or drops it. What the tab line and the keep-open
 * notice say is read off the same records.
 */
import { beforeEach, describe, expect, it } from "vitest"
import { TxInFlightError, WalletError } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  memoryBackend,
  openDatabase,
  trackSubmission,
  userFlowActive,
  type MemoryBackend,
  type OperationRecord,
} from "@obsidion/front-core/headless"
import {
  currentOperation,
  runBackgroundOperation,
  runListedOperation,
  runOperation,
  SAFE_SHOWN_MS,
  selectKeepOpenNotice,
  selectTabLine,
  tabLineOf,
  type OperationFlow,
  type OperationHandle,
  type RunOptions,
} from "../../src/operations/operations"

const hash = `0x${"ab".repeat(32)}`
const flush = () => new Promise((r) => setTimeout(r, 0))
/** The web's test, less the passkey: a flow the user stopped throws this. */
const cancelled = (err: unknown) => err instanceof Error && err.message === "Cancelled"

let backend: MemoryBackend
let session: ReturnType<typeof openSession>

/** A session's operations over memory, with a page's prover and clock. */
function openSession() {
  backend = memoryBackend()
  const now = () => Date.now()
  return {
    operations: createOperations({ db: openDatabase(backend), now }),
    page: { prover: createProver({ now }), now },
  }
}

beforeEach(() => {
  session = openSession()
})

/** The session's record of `operationId`, as committed. */
const operationRecord = (operationId: string) =>
  session.operations.view.get().records.find((r) => r.operationId === operationId)

/** What the prover's stage marks on the record once the passkey has signed. */
const proving = (operationId: string) =>
  session.operations.apply(operationId, { type: "proving", at: Date.now() })

describe("runOperation", () => {
  it("returns the flow's result even when the settle write fails, and stays unsettled", async () => {
    const result = await runOperation(
      session,
      cancelled,
      { operationId: "op-full", flow: "send", summary: "$1 to @bob" },
      async () => {
        backend.failing.commits = true
        return "done"
      },
    )
    expect(result).toBe("done")
    expect(operationRecord("op-full")?.state).toBe("local")
  })

  it("is local until it holds the hash, then settles with the flow", async () => {
    let seen: string | undefined
    await runOperation(
      session,
      cancelled,
      { operationId: "op-send", flow: "send", summary: "$25" },
      async (op) => {
        expect(operationRecord("op-send")?.state).toBe("local")
        await op.sent(hash)
        seen = operationRecord("op-send")?.state
        return hash
      },
      (h) => h,
    )
    expect(seen).toBe("sent")
    expect(operationRecord("op-send")).toMatchObject({ state: "settled", txHash: hash })
  })

  it("refuses the send when the operation did not save the hash", async () => {
    let node = false
    const refused = runOperation(
      session,
      cancelled,
      { operationId: "op-gone", flow: "send", summary: "$25" },
      async (op) => {
        await session.operations.remove("op-gone")
        await op.sent(hash)
        node = true
      },
    )
    await expect(refused).rejects.toMatchObject({ code: "invariant" })
    expect(node).toBe(false)
  })

  it("drops the record when nothing was sent", async () => {
    const cancel = new Error("Cancelled")
    const stopped = runOperation(
      session,
      cancelled,
      { operationId: "op-c", flow: "send", summary: "$1" },
      async () => {
        throw cancel
      },
    )
    await expect(stopped).rejects.toBe(cancel)
    expect(operationRecord("op-c")).toBeUndefined()
  })

  it("drops the record of a flow the front's test calls cancelled, even once proving began", async () => {
    const closed = new Error("prompt closed")
    const stopped = runOperation(
      session,
      (err) => err === closed,
      { operationId: "op-x", flow: "send", summary: "$1" },
      async () => {
        await proving("op-x")
        throw closed
      },
    )
    await expect(stopped).rejects.toBe(closed)
    expect(operationRecord("op-x")).toBeUndefined()
  })

  it("drops the record when the flow failed before proving began", async () => {
    const unregistered = new WalletError("contact.unregistered", "@bob", { data: { tag: "bob" } })
    const failed = runOperation(
      session,
      cancelled,
      { operationId: "op-r", flow: "send", summary: "$1" },
      async () => {
        throw unregistered
      },
    )
    await expect(failed).rejects.toBe(unregistered)
    expect(operationRecord("op-r")).toBeUndefined()
  })

  it.each([
    "Assertion failed: Gas settings exceed whitelist max_fee",
    "Assertion failed: allowance exhausted",
  ])(
    "fails, not drops, a send whose screen handed off before proving began: %s",
    async (refusal) => {
      const failed = runOperation(
        session,
        cancelled,
        { operationId: "op-h", flow: "send", summary: "$1" },
        async () => {
          await session.operations.apply("op-h", { type: "handedOff", at: Date.now() })
          throw new Error(refusal)
        },
      )
      await expect(failed).rejects.toThrow(refusal)
      expect(operationRecord("op-h")).toMatchObject({
        state: "failed",
        failure: { code: "unknown" },
      })
    },
  )

  it("fails a local operation with the flow's error once proving began", async () => {
    const teeDown = new Error("TEE unavailable")
    const failed = runOperation(
      session,
      cancelled,
      { operationId: "op-f", flow: "send", summary: "$1" },
      async () => {
        await proving("op-f")
        throw teeDown
      },
    )
    await expect(failed).rejects.toBe(teeDown)
    expect(operationRecord("op-f")).toMatchObject({ state: "failed", failure: { code: "unknown" } })
  })

  it("keeps the code a failure carries, its own or its cause's", async () => {
    const fail = (operationId: string, err: Error) =>
      expect(
        runOperation(session, cancelled, { operationId, flow: "send", summary: "$1" }, async () => {
          await proving(operationId)
          throw err
        }),
      ).rejects.toBe(err)
    await fail("op-own", new WalletError("registration.ticketRefused"))
    await fail("op-cause", new Error("prepare", { cause: new WalletError("timeout") }))
    expect(operationRecord("op-own")?.failure?.code).toBe("registration.ticketRefused")
    expect(operationRecord("op-cause")?.failure?.code).toBe("timeout")
  })

  it("keeps a transfer that failed before its proof; only an automatic retry drops a retryable one", async () => {
    const claim = {
      networkId: "0xnet",
      token: {} as never,
      amountAtomic: "1",
      flavor: "direct",
      linkId: "L",
    } as const
    const send = { networkId: "0xnet", token: {} as never, amountAtomic: "1", to: "0xbob" }
    const fail = (
      operationId: string,
      transfer: Extract<Parameters<OperationHandle["transfer"]>[0], { kind: OperationFlow }>,
      err: Error,
      opts?: RunOptions,
    ) =>
      expect(
        runOperation(
          session,
          cancelled,
          { operationId, flow: transfer.kind, summary: "$1" },
          async (op) => {
            await op.transfer(transfer)
            throw err
          },
          undefined,
          opts,
        ),
      ).rejects.toBe(err)
    const auto = { dropRetryable: true }
    await fail("op-send", { kind: "send", payload: send }, new WalletError("timeout"))
    await fail("op-tap", { kind: "paylink-claim", payload: claim }, new WalletError("timeout"))
    const final = new WalletError("registration.ticketRefused")
    await fail("op-final", { kind: "paylink-claim", payload: claim }, final, auto)
    await fail(
      "op-retry",
      { kind: "paylink-claim", payload: claim },
      new WalletError("paylink.voucherUnread"),
      auto,
    )
    for (const id of ["op-send", "op-tap", "op-final"])
      expect(operationRecord(id)).toMatchObject({ state: "failed", readAt: expect.any(Number) })
    expect(operationRecord("op-retry")).toBeUndefined()
  })

  it("leaves a sent operation to the chain when the flow lost track of it", async () => {
    const store = session.operations
    const lost = runOperation(
      session,
      cancelled,
      { operationId: "op-l", flow: "send", summary: "$1" },
      async () => {
        await store.apply("op-l", { type: "sent", txHash: hash })
        throw new TxInFlightError(hash, new Error("socket closed"))
      },
    )
    await expect(lost).rejects.toBeInstanceOf(TxInFlightError)
    expect(operationRecord("op-l")?.state).toBe("sent")
    expect(store.live.get().has("op-l")).toBe(false)
  })

  it("marks an in-flight operation sent from its error when nothing announced the hash", async () => {
    const store = session.operations
    const lost = runOperation(
      session,
      cancelled,
      { operationId: "op-w", flow: "send", summary: "$1" },
      async () => {
        const submission = trackSubmission(session.page.prover.progress, "op-w")
        await session.page.prover.turn(async ({ stage }) =>
          stage(ProvingStage.Mining, "op-w", hash),
        )
        submission.stop()
        throw new TxInFlightError(hash, new Error("socket closed"))
      },
    )
    await expect(lost).rejects.toBeInstanceOf(TxInFlightError)
    expect(operationRecord("op-w")).toMatchObject({ state: "sent", txHash: hash })
    expect(store.live.get().has("op-w")).toBe(false)
  })

  it("leaves a burn that may still land to the chain with the hash it was sent under", async () => {
    const store = session.operations
    await runOperation(
      session,
      cancelled,
      { operationId: "op-b", flow: "withdraw", summary: "$1" },
      async (op) => {
        op.leaveToChain(hash)
        return "pending-record"
      },
    )
    expect(operationRecord("op-b")).toMatchObject({ state: "sent", txHash: hash })
    expect(store.live.get().has("op-b")).toBe(false)
  })

  it("fails a sent operation with the flow's error when the chain turned it down", async () => {
    const turnedDown = new Error("The network dropped this payment")
    const dropped = runOperation(
      session,
      cancelled,
      { operationId: "op-d", flow: "send", summary: "$1" },
      async (op) => {
        await op.sent(hash)
        expect(operationRecord("op-d")?.state).toBe("sent")
        throw turnedDown
      },
    )
    await expect(dropped).rejects.toBe(turnedDown)
    expect(operationRecord("op-d")).toMatchObject({
      state: "failed",
      failure: { code: "unknown" },
    })
    expect(operationRecord("op-d")?.cause).toBeUndefined()
  })

  it("binds the tab to a live operation", async () => {
    const store = session.operations
    await store.begin({
      operationId: "op-visitor",
      flow: "paylink-claim",
      summary: "$1",
    })
    try {
      expect(!!store.tabBound.get()).toBe(true)
    } finally {
      await store.remove("op-visitor")
    }
    expect(!!store.tabBound.get()).toBe(false)
  })

  it("holds the single-flight gate while it runs", async () => {
    let gated = false
    await runOperation(
      session,
      cancelled,
      { operationId: "op-g", flow: "send", summary: "$1" },
      async () => {
        gated = userFlowActive(session.page.prover.state.get())
      },
    )
    expect(gated).toBe(true)
    expect(userFlowActive(session.page.prover.state.get())).toBe(false)
  })
})

describe("currentOperation", () => {
  it("is the outermost live operation; every live local record still binds the tab", async () => {
    const store = session.operations
    let release!: () => void
    const parentDone = runOperation(
      session,
      cancelled,
      { operationId: "parent", flow: "paylink-claim", summary: "$5 paylink" },
      () =>
        runOperation(
          session,
          cancelled,
          { operationId: "child", flow: "deposit", summary: "Deposit address", parent: "parent" },
          () => new Promise<void>((resolve) => (release = resolve)),
        ),
    )
    await flush()
    await flush()
    const records = store.view.get().records
    expect(records.find((r) => r.operationId === "child")?.parent).toBe("parent")
    const current = () => currentOperation(store.running.get(), store.live.get())
    expect(current()?.operationId).toBe("parent")
    // The child alone binds the tab once its parent stopped running.
    store.release("parent")
    expect(current()?.operationId).toBe("child")
    expect(store.tabBound.get()).toBeDefined()
    release()
    await parentDone
    expect(current()).toBeUndefined()
  })
})

describe("a background operation", () => {
  it("is listed in no notification, names no busy label, and leaving does not lose it", async () => {
    const store = session.operations
    await store.begin({
      operationId: "op-bg",
      flow: "deposit",
      summary: "Deposit address",
      resumable: true,
      background: true,
    })
    try {
      expect(store.live.get().has("op-bg")).toBe(true)
      expect(!!store.tabBound.get()).toBe(false)
      expect(currentOperation(store.view.get().records, store.live.get())).toBeUndefined()
      expect(store.running.get().map((r) => r.operationId)).not.toContain("op-bg")
    } finally {
      await store.remove("op-bg")
    }
  })
})

describe("runBackgroundOperation", () => {
  const step = { operationId: "op-step", flow: "migration" as const, summary: "Upgrade" }

  it("runs a background record outside the user's gate, and a user flow raised meanwhile waits it out", async () => {
    let release!: () => void
    const running = runBackgroundOperation(
      session,
      cancelled,
      step,
      () => new Promise<void>((r) => (release = r)),
    )
    await flush()
    expect(operationRecord("op-step")).toMatchObject({ state: "local", background: true })
    expect(userFlowActive(session.page.prover.state.get())).toBe(false)
    expect(!!session.operations.tabBound.get()).toBe(false)
    let sent = false
    const user = runOperation(
      session,
      cancelled,
      { operationId: "op-user", flow: "send", summary: "$1" },
      async () => {
        sent = true
      },
    )
    await flush()
    expect(sent).toBe(false)
    release()
    await Promise.all([running, user])
    expect(sent).toBe(true)
    expect(operationRecord("op-step")?.state).toBe("settled")
  })

  it("drops a step that failed before proving, and fails one a reload cut off while proving", async () => {
    const store = session.operations
    const relayerDown = new Error("relayer unavailable")
    await expect(
      runBackgroundOperation(session, cancelled, step, async () => {
        throw relayerDown
      }),
    ).rejects.toBe(relayerDown)
    expect(operationRecord("op-step")).toBeUndefined()
    await store.begin({ ...step, background: true }, 9_000)
    await store.apply("op-step", { type: "proving", at: Date.now() })
    store.release("op-step")
    await store.sweep(10_000, 20_000)
    expect(operationRecord("op-step")).toMatchObject({ state: "failed", cause: "interrupted" })
  })
})

describe("runListedOperation", () => {
  it("lists the operation and keeps the tab, but raises no user flow, so a background step inside runs", async () => {
    const steps: boolean[] = []
    await runListedOperation(
      session,
      cancelled,
      { operationId: "op-listed", flow: "migration", summary: "Upgrade" },
      async () => {
        expect(userFlowActive(session.page.prover.state.get())).toBe(false)
        expect(operationRecord("op-listed")).toMatchObject({ state: "local" })
        expect(operationRecord("op-listed")?.background).toBeFalsy()
        expect(!!session.operations.tabBound.get()).toBe(true)
        await runBackgroundOperation(
          session,
          cancelled,
          { operationId: "op-step", flow: "migration", summary: "Upgrade" },
          async () => void steps.push(userFlowActive(session.page.prover.state.get())),
        )
      },
    )
    expect(steps).toEqual([false])
    expect(operationRecord("op-listed")?.state).toBe("settled")
  })

  it("removes the record of a flow that stopped before anything was proven", async () => {
    await expect(
      runListedOperation(
        session,
        cancelled,
        { operationId: "op-stop", flow: "migration", summary: "Upgrade" },
        () => Promise.reject(new Error("stopped")),
      ),
    ).rejects.toThrow("stopped")
    expect(operationRecord("op-stop")).toBeUndefined()
  })
})

describe("tabLineOf", () => {
  const record = (state: string) => ({ operationId: "t", flow: "send", state } as OperationRecord)

  it("keeps the tab while this page proves the operation, and frees it once sent", () => {
    expect(tabLineOf(record("local"), true)).toBe("keep")
    expect(tabLineOf(record("sent"), true)).toBe("safe")
    expect(tabLineOf(record("sent"), false)).toBe("safe")
  })

  it("says nothing for a record no flow in this page runs, one that ended, or none", () => {
    expect(tabLineOf(record("local"), false)).toBeUndefined()
    expect(tabLineOf(record("settled"), true)).toBeUndefined()
    expect(tabLineOf(null, true)).toBeUndefined()
  })
})

describe("selectTabLine", () => {
  it("reads the line of the operation it names off the records, and none without a name", () => {
    const records = [
      { operationId: "a", flow: "send", state: "local" },
      { operationId: "b", flow: "send", state: "sent" },
    ] as OperationRecord[]
    const live = new Set(["a"])
    expect(selectTabLine(records, live, "a")).toBe("keep")
    expect(selectTabLine(records, live, "b")).toBe("safe")
    expect(selectTabLine(records, live, "gone")).toBeUndefined()
    expect(selectTabLine(records, live, undefined)).toBeUndefined()
  })
})

describe("selectKeepOpenNotice", () => {
  const record = (state: string) =>
    ({ operationId: "k", flow: "send", state, summary: "$1" } as OperationRecord)
  const none = { notice: undefined, shown: undefined }

  it("keeps the tab while the operation binds it, then says it is safe for a moment once sent", () => {
    const bound = record("local")
    const keep = selectKeepOpenNotice(bound, [bound], undefined, 1_000)
    expect(keep.notice).toEqual({ operation: bound, line: "keep" })
    // What it showed stays the same object while it holds, so a front stores it only on a change.
    expect(selectKeepOpenNotice(bound, [bound], keep.shown, 1_500).shown).toBe(keep.shown)
    const sent = record("sent")
    const safe = selectKeepOpenNotice(undefined, [sent], keep.shown, 2_000)
    expect(safe.notice).toEqual({ operation: sent, line: "safe" })
    const shown = selectKeepOpenNotice(undefined, [sent], safe.shown, 2_000 + SAFE_SHOWN_MS - 1)
    expect(shown.notice).toEqual({ operation: sent, line: "safe" })
    expect(shown.shown).toBe(safe.shown)
    expect(selectKeepOpenNotice(undefined, [sent], safe.shown, 2_000 + SAFE_SHOWN_MS)).toEqual(none)
  })

  it("says it failed for a moment once the operation it followed failed", () => {
    const bound = record("local")
    const { shown } = selectKeepOpenNotice(bound, [bound], undefined, 0)
    const failed = record("failed")
    const said = selectKeepOpenNotice(undefined, [failed], shown, 1_000)
    expect(said.notice).toEqual({ operation: failed, line: "failed" })
    expect(selectKeepOpenNotice(undefined, [failed], said.shown, 1_000 + SAFE_SHOWN_MS)).toEqual(
      none,
    )
    expect(selectKeepOpenNotice(undefined, [failed], undefined, 0)).toEqual(none)
  })

  it("holds the keep line while a flow that let go of the tab has yet to record its ending", () => {
    const bound = record("local")
    const { shown } = selectKeepOpenNotice(bound, [bound], undefined, 0)
    const held = selectKeepOpenNotice(undefined, [bound], shown, 1_000)
    expect(held.notice).toEqual({ operation: bound, line: "keep" })
    expect(held.shown).toBe(shown)
  })

  it("shows nothing once the operation went, nor for one it never followed", () => {
    const bound = record("local")
    const { shown } = selectKeepOpenNotice(bound, [bound], undefined, 0)
    expect(selectKeepOpenNotice(undefined, [], shown, 0)).toEqual(none)
    expect(selectKeepOpenNotice(undefined, [record("sent")], undefined, 0)).toEqual(none)
  })
})
