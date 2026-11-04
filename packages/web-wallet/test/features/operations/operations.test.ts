/**
 * One path for every user transaction: an operation is tab-bound until its flow's record holds the
 * hash, and a reload or a takeover settles it either way. A record from before this tab became
 * active that never got a hash fails at once; one with a hash is left to the chain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { testPage, testCore } from "../../support/page"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  TRANSACTIONS_STORAGE_KEY,
  TxInFlightError,
  trackSubmission,
  WalletError,
} from "@obsidion/front-core"
import { activeNamespace, closeSession, switchSession } from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import { testWalletDbs } from "../../support/fakeWalletDb"
import {
  currentOperation,
  leavingLosesTransaction,
  runBackgroundOperation,
  runListedOperation,
  runOperation,
} from "../../../src/features/operations/operations"
import { userFlowActive } from "../../../src/features/provingGate"
import { recoverInterrupted } from "../../../src/features/operations/operationsTasks"
import { operationText } from "../../../src/features/operations/operationEntries"
import { sponsorshipErrorCopy } from "../../../src/features/allowance/sponsorshipError"
import { operationRecord, testOperations } from "../../support/operations"

const hash = `0x${"ab".repeat(32)}`
const flush = () => new Promise((r) => setTimeout(r, 0))
/** An ended operation's description: its summary, then the words for how it ended. */
const described = (summary: string, words: string) => [summary, words].join(". ")

beforeEach(() => {
  localStorage.clear()
  opened()
})

afterEach(() => {
  vi.restoreAllMocks()
  closeSession()
})

const opened = () => switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage()))
const activity = () => opened().activity
const sweepStores = () => {
  const { db, activity, withdrawals } = opened()
  return { db, activity, withdrawals, operations: testOperations() }
}

describe("runOperation", () => {
  it("returns the flow's result even when the settle write fails, and stays unsettled", async () => {
    const result = await runOperation(
      { operationId: "op-full", flow: "send", summary: "$1 to @bob" },
      async () => {
        testWalletDbs().onApply = () => {
          throw new Error("QuotaExceededError")
        }
        return "done"
      },
    )
    expect(result).toBe("done")
    expect(operationRecord("op-full")?.state).toBe("local")
  })

  it("is local until the flow's record holds the hash, then settles with the flow", async () => {
    let seen: string | undefined
    await runOperation(
      { operationId: "op-send", flow: "send", summary: "$25" },
      async () => {
        expect(operationRecord("op-send")?.state).toBe("local")
        const submission = trackSubmission("op-send")
        provingProgress.emitStageStart(ProvingStage.Mining, "op-send", hash)
        submission.stop()
        await flush()
        seen = operationRecord("op-send")?.state
        return hash
      },
      (h) => h,
    )
    expect(seen).toBe("sent")
    expect(operationRecord("op-send")).toMatchObject({ state: "settled", txHash: hash })
  })

  it("drops the record when nothing was sent", async () => {
    const cancelled = runOperation(
      { operationId: "op-c", flow: "send", summary: "$1" },
      async () => {
        throw new Error("Cancelled")
      },
    )
    await expect(cancelled).rejects.toThrow("Cancelled")
    expect(operationRecord("op-c")).toBeUndefined()
  })

  it("drops the record when the flow failed before proving began", async () => {
    const unregistered = new WalletError("contact.unregistered", "@bob", { data: { tag: "bob" } })
    const failed = runOperation({ operationId: "op-r", flow: "send", summary: "$1" }, async () => {
      throw unregistered
    })
    await expect(failed).rejects.toBe(unregistered)
    expect(operationRecord("op-r")).toBeUndefined()
  })

  it.each([
    ["Assertion failed: Gas settings exceed whitelist max_fee", /network fees are too high/],
    ["Assertion failed: allowance exhausted", /no sponsored transactions left/],
  ])(
    "fails, not drops, a send whose screen handed off before proving began: %s",
    async (refusal, copy) => {
      const failed = runOperation(
        { operationId: "op-h", flow: "send", summary: "$1" },
        async () => {
          await testOperations().apply("op-h", { type: "handedOff", at: Date.now() })
          throw new Error(refusal)
        },
      )
      await expect(failed).rejects.toThrow(refusal)
      const record = operationRecord("op-h")
      expect(record).toMatchObject({ state: "failed", error: refusal })
      const { description } = operationText(record!)
      expect(description).toBe(
        described("$1", sponsorshipErrorCopy(refusal, "contact:send")!.message),
      )
      expect(description).toMatch(copy)
    },
  )

  it("fails a local operation with the flow's error once proving began", async () => {
    const teeDown = new Error("TEE unavailable")
    const failed = runOperation({ operationId: "op-f", flow: "send", summary: "$1" }, async () => {
      provingProgress.emitStageStart(ProvingStage.Simulating, "op-f")
      await flush()
      throw teeDown
    })
    await expect(failed).rejects.toBe(teeDown)
    expect(operationRecord("op-f")).toMatchObject({
      state: "failed",
      error: teeDown.message,
      failure: { code: "unknown" },
    })
  })

  it("keeps the code a failure carries, its own or its cause's", async () => {
    const fail = (operationId: string, err: Error) =>
      expect(
        runOperation({ operationId, flow: "send", summary: "$1" }, async () => {
          provingProgress.emitStageStart(ProvingStage.Simulating, operationId)
          await flush()
          throw err
        }),
      ).rejects.toBe(err)
    await fail("op-own", new WalletError("registration.ticketRefused"))
    await fail("op-cause", new Error("prepare", { cause: new WalletError("timeout") }))
    expect(operationRecord("op-own")?.failure?.code).toBe("registration.ticketRefused")
    expect(operationRecord("op-cause")?.failure?.code).toBe("timeout")
  })

  it("leaves a sent operation to the chain when the flow lost track of it", async () => {
    const store = testOperations()
    const lost = runOperation({ operationId: "op-l", flow: "send", summary: "$1" }, async () => {
      await store.apply("op-l", { type: "sent", txHash: hash })
      throw new TxInFlightError(hash, new Error("socket closed"))
    })
    await expect(lost).rejects.toBeInstanceOf(TxInFlightError)
    expect(operationRecord("op-l")?.state).toBe("sent")
    expect(store.live.get().has("op-l")).toBe(false)
  })

  it("marks an in-flight operation sent from its error when nothing announced the hash", async () => {
    const store = testOperations()
    const lost = runOperation({ operationId: "op-w", flow: "send", summary: "$1" }, async () => {
      const submission = trackSubmission("op-w", { announce: false })
      provingProgress.emitStageStart(ProvingStage.Mining, "op-w", hash)
      submission.stop()
      throw new TxInFlightError(hash, new Error("socket closed"))
    })
    await expect(lost).rejects.toBeInstanceOf(TxInFlightError)
    expect(operationRecord("op-w")).toMatchObject({ state: "sent", txHash: hash })
    expect(store.live.get().has("op-w")).toBe(false)
  })

  it("leaves a burn that may still land to the chain with the hash it was sent under", async () => {
    const store = testOperations()
    await runOperation({ operationId: "op-b", flow: "withdraw", summary: "$1" }, async (op) => {
      op.leaveToChain(hash)
      return "pending-record"
    })
    expect(operationRecord("op-b")).toMatchObject({ state: "sent", txHash: hash })
    expect(store.live.get().has("op-b")).toBe(false)
  })

  it("fails a sent operation with the flow's error when the chain turned it down", async () => {
    const turnedDown = new Error("The network dropped this payment")
    const dropped = runOperation({ operationId: "op-d", flow: "send", summary: "$1" }, async () => {
      const submission = trackSubmission("op-d")
      provingProgress.emitStageStart(ProvingStage.Mining, "op-d", hash)
      submission.stop()
      await flush()
      expect(operationRecord("op-d")?.state).toBe("sent")
      throw turnedDown
    })
    await expect(dropped).rejects.toBe(turnedDown)
    expect(operationRecord("op-d")).toMatchObject({ state: "failed", error: turnedDown.message })
    expect(operationRecord("op-d")?.cause).toBeUndefined()
  })

  it("binds the tab to a live operation", async () => {
    const store = testOperations()
    await store.begin({
      operationId: "op-visitor",
      flow: "paylink-claim",
      summary: "$1",
    })
    try {
      expect(leavingLosesTransaction()).toBe(true)
    } finally {
      await store.remove("op-visitor")
    }
    expect(leavingLosesTransaction()).toBe(false)
  })

  it("holds the single-flight gate while it runs", async () => {
    let gated = false
    await runOperation({ operationId: "op-g", flow: "send", summary: "$1" }, async () => {
      gated = userFlowActive()
    })
    expect(gated).toBe(true)
    expect(userFlowActive()).toBe(false)
  })
})

describe("currentOperation", () => {
  it("is the outermost live operation; every live local record still binds the tab", async () => {
    const store = testOperations()
    let release!: () => void
    const parentDone = runOperation(
      { operationId: "parent", flow: "paylink-claim", summary: "$5 paylink" },
      () =>
        runOperation(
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
    const store = testOperations()
    await store.begin({
      operationId: "op-bg",
      flow: "deposit",
      summary: "Deposit address",
      resumable: true,
      background: true,
    })
    try {
      expect(store.live.get().has("op-bg")).toBe(true)
      expect(leavingLosesTransaction()).toBe(false)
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
    const running = runBackgroundOperation(step, () => new Promise<void>((r) => (release = r)))
    await flush()
    expect(operationRecord("op-step")).toMatchObject({ state: "local", background: true })
    expect(userFlowActive()).toBe(false)
    expect(leavingLosesTransaction()).toBe(false)
    let sent = false
    const user = runOperation({ operationId: "op-user", flow: "send", summary: "$1" }, async () => {
      sent = true
    })
    await flush()
    expect(sent).toBe(false)
    release()
    await Promise.all([running, user])
    expect(sent).toBe(true)
    expect(operationRecord("op-step")?.state).toBe("settled")
  })

  it("drops a step that failed before proving, and fails one a reload cut off while proving", async () => {
    const store = testOperations()
    const relayerDown = new Error("relayer unavailable")
    await expect(
      runBackgroundOperation(step, async () => {
        throw relayerDown
      }),
    ).rejects.toBe(relayerDown)
    expect(operationRecord("op-step")).toBeUndefined()
    await store.begin({ ...step, background: true }, 9_000)
    await store.apply("op-step", { type: "proving", at: Date.now() })
    store.release("op-step")
    await recoverInterrupted(sweepStores(), 10_000, 20_000)
    expect(operationRecord("op-step")).toMatchObject({ state: "failed", cause: "interrupted" })
  })
})

describe("runListedOperation", () => {
  it("lists the operation and keeps the tab, but raises no user flow, so a background step inside runs", async () => {
    const steps: boolean[] = []
    await runListedOperation(
      { operationId: "op-listed", flow: "migration", summary: "Upgrade" },
      async () => {
        expect(userFlowActive()).toBe(false)
        expect(operationRecord("op-listed")).toMatchObject({ state: "local" })
        expect(operationRecord("op-listed")?.background).toBeFalsy()
        expect(leavingLosesTransaction()).toBe(true)
        await runBackgroundOperation(
          { operationId: "op-step", flow: "migration", summary: "Upgrade" },
          async () => void steps.push(userFlowActive()),
        )
      },
    )
    expect(steps).toEqual([false])
    expect(operationRecord("op-listed")?.state).toBe("settled")
  })

  it("removes the record of a flow that stopped before anything was proven", async () => {
    await expect(
      runListedOperation({ operationId: "op-stop", flow: "migration", summary: "Upgrade" }, () =>
        Promise.reject(new Error("stopped")),
      ),
    ).rejects.toThrow("stopped")
    expect(operationRecord("op-stop")).toBeUndefined()
  })
})

describe("recoverInterrupted", () => {
  const activeSince = 10_000
  const now = 20_000

  async function sendRow(operationId: string, txHash = "") {
    const rows = activity()
    await rows.insertPending({
      networkId: "0xnet",
      id: operationId,
      operationId,
      action: "send",
      token: {
        address: "0x1",
        name: "DAI",
        symbol: "DAI",
        decimals: 18,
        logo: "",
        price: 1,
        amount: 1,
      },
      amountAtomic: 10n ** 18n,
      timestamp: activeSince - 1,
      status: "pending",
      txHash,
      to: "0x2",
    })
    return () => rows.get(operationId)
  }

  it("fails a withdrawal a reload cut off before submit, and keeps one that was sent", async () => {
    const withdrawals = opened().withdrawals
    const seed = (localId: string, l2TxHash?: string) =>
      withdrawals.create({
        localId,
        networkId: "0xnet",
        recipient: `0x${"22".repeat(20)}`,
        recipientProvenance: "saved-recipient",
        amount: "12.1",
        tokenSymbol: "DAI",
        phase: "submitting",
        startTime: activeSince - 5_000,
        ...(l2TxHash ? { l2TxHash } : {}),
      } as Parameters<typeof withdrawals.create>[0])
    await seed("cut-off")
    await seed("sent", hash)
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect((await withdrawals.get("cut-off"))?.phase).toBe("failed")
    expect((await withdrawals.get("sent"))?.phase).toBe("submitting")
  })

  it("fails a send row and every operation from before this tab became active, never this tab's", async () => {
    const ops = testOperations()
    await ops.begin({ operationId: "old", flow: "send", summary: "$1" }, activeSince - 1)
    await ops.apply("old", { type: "proving", at: Date.now() })
    ops.release("old")
    await ops.begin(
      { operationId: "other-scope", flow: "paylink-claim", summary: "$1" },
      activeSince - 1,
    )
    await ops.apply("other-scope", { type: "proving", at: Date.now() })
    ops.release("other-scope")
    await ops.begin({ operationId: "never-proved", flow: "send", summary: "$1" }, activeSince - 1)
    ops.release("never-proved")
    await ops.begin({ operationId: "new", flow: "send", summary: "$1" }, activeSince + 1)
    const row = await sendRow("old")
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(operationRecord("old")).toMatchObject({ state: "failed", cause: "interrupted" })
    expect(operationRecord("other-scope")).toMatchObject({ state: "failed", cause: "interrupted" })
    expect(operationRecord("never-proved")).toBeUndefined()
    expect(operationRecord("new")?.state).toBe("local")
    expect((await row())?.status).toBe("failed")
  })

  it("stamps a sent operation's hash onto the flow's records, so neither is failed", async () => {
    const ops = testOperations()
    await ops.begin({ operationId: "rep", flow: "send", summary: "$1" }, 1)
    await ops.apply("rep", { type: "sent", txHash: hash })
    ops.release("rep")
    const row = await sendRow("rep")
    const withdrawals = opened().withdrawals
    await withdrawals.create({
      localId: "rep-burn",
      operationId: "rep",
      networkId: "0xnet",
      recipient: `0x${"22".repeat(20)}`,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: activeSince - 5_000,
    } as Parameters<typeof withdrawals.create>[0])
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(await row()).toMatchObject({ status: "pending", txHash: hash })
    expect(await withdrawals.get("rep-burn")).toMatchObject({ phase: "submitting", l2TxHash: hash })
    expect(operationRecord("rep")?.state).toBe("sent")
  })

  it("saves an operation's hash on its row and its burn together, or on neither", async () => {
    const ops = testOperations()
    await ops.begin({ operationId: "pair", flow: "send", summary: "$1" }, 1)
    await ops.apply("pair", { type: "sent", txHash: hash })
    ops.release("pair")
    const row = await sendRow("pair")
    const withdrawals = opened().withdrawals
    await withdrawals.create({
      localId: "pair-burn",
      operationId: "pair",
      networkId: "0xnet",
      recipient: `0x${"22".repeat(20)}`,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "DAI",
      phase: "submitting",
      startTime: activeSince - 5_000,
    } as Parameters<typeof withdrawals.create>[0])
    testWalletDbs().onApply = (_version, written) => {
      if (written.some(([key]) => key.includes("acct/withdrawals/pair-burn")))
        throw new Error("disk full")
    }
    await recoverInterrupted(sweepStores(), activeSince, now)
    testWalletDbs().onApply = undefined
    expect((await row())?.txHash).toBe("")
    expect((await withdrawals.get("pair-burn"))?.l2TxHash).toBeUndefined()
  })

  it("sends, not fails, a local operation whose flow's record holds the hash", async () => {
    const ops = testOperations()
    await ops.begin({ operationId: "rep2", flow: "send", summary: "$1" }, 1)
    await ops.apply("rep2", { type: "proving", at: Date.now() })
    ops.release("rep2")
    const row = await sendRow("rep2", hash)
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(operationRecord("rep2")).toMatchObject({ state: "sent", txHash: hash })
    expect((await row())?.status).toBe("pending")
  })

  it("sends, not fails, a local operation whose legacy row holds the hash, once an open lands", async () => {
    const token = { address: "0x1", name: "DAI", symbol: "DAI", decimals: 18, logo: "", price: 1 }
    const legacy = {
      operationId: "imported",
      action: "send",
      token: { ...token, amount: 1 },
      amountAtomic: "1",
      timestamp: 1,
      status: "pending",
      txHash: hash,
    }
    await walletStorage.commitItem(`obsidion.${TRANSACTIONS_STORAGE_KEY}`, JSON.stringify([legacy]))
    let failed = false
    testWalletDbs().onApply = (_version, ops) => {
      if (failed || !ops.some(([key]) => key.endsWith("acct/meta/activity"))) return
      failed = true
      throw new Error("disk full")
    }
    const ops = testOperations()
    await ops.begin({ operationId: "imported", flow: "send", summary: "$1" }, 1)
    await ops.apply("imported", { type: "proving", at: Date.now() })
    ops.release("imported")
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(failed).toBe(true)
    // A store that did not open is not empty: nothing is failed until a later page reads it.
    expect(operationRecord("imported")).toMatchObject({ state: "local" })
    closeSession()
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(operationRecord("imported")).toMatchObject({ state: "sent", txHash: hash })
  })

  it("sends an operation begun the moment this tab became active whose flow's record holds the hash", async () => {
    const ops = testOperations()
    await ops.begin({ operationId: "edge", flow: "send", summary: "$1" }, activeSince)
    await ops.apply("edge", { type: "proving", at: Date.now() })
    ops.release("edge")
    await sendRow("edge", hash)
    await recoverInterrupted(sweepStores(), activeSince, now)
    expect(operationRecord("edge")).toMatchObject({ state: "sent", txHash: hash })
  })
})
