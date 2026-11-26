/**
 * The leave prompt is the one thing between a running proof and a closed tab, so it is up exactly
 * while leaving would lose the transaction, and never otherwise. An exit the app starts asks before
 * it stops the page's work, so a user who stays keeps a working page.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import { ProvingStage } from "@obsidion/core/types"
import type { Analytics } from "../../../src/lib/analytics"
import { leaveTestPage } from "../../support/page"

/** Each test is a new page, running as the active tab. */
async function page() {
  vi.resetModules()
  const { memoryStore, trackSubmission } = await import("@obsidion/front-core")
  const { runOperation } = await import("@obsidion/wallet-features/operations/operations")
  const { flowCancelled } = await import("@obsidion/wallet-features/operations/flowCancelled")
  const { LeaveGuardMount } = await import("../../../src/features/operations/LeaveGuardMount")
  const { revokeTab } = await import("../../../src/platform/storage/activeTab")
  const { beforePageExit, leavePage } = await import("../../../src/platform/storage/walletStorage")
  const session = (await import("../../support/operations")).testSession()
  const tab = memoryStore<"pending" | "active" | "revoked">("active")
  return {
    trackSubmission,
    runOperation,
    flowCancelled,
    session,
    LeaveGuardMount,
    tab,
    revoke: () => revokeTab(tab),
    beforePageExit,
    leavePage,
  }
}

let m: Awaited<ReturnType<typeof page>>
let container: HTMLDivElement
let root: Root
let finish: (() => void) | undefined
let fireEvent: MockInstance<Analytics["fireEvent"]>
/** The running operation's hash save, as its flow's `onTxHash` makes it. */
let saveHash: ((txHash: string) => Promise<void>) | undefined

beforeEach(async () => {
  m = await page()
  const { LeaveGuardMount, tab } = m
  container = document.createElement("div")
  document.body.appendChild(container)
  root = (await import("../../support/page")).pageRoot(container)
  fireEvent = vi.spyOn((await import("../../support/analytics")).testAnalytics(), "fireEvent")
  await act(async () => root.render(<LeaveGuardMount tab={tab} />))
})

afterEach(async () => {
  await act(async () => finish?.())
  finish = undefined
  await act(async () => root.unmount())
  container.remove()
  fireEvent.mockRestore()
  leaveTestPage()
})

function leave(): boolean {
  const event = new Event("beforeunload", { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

/** An exit the app starts, where the user answers its question with `leaves`. */
async function exit(leaves: boolean) {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(leaves)
  const assign = vi.fn()
  vi.stubGlobal("location", { assign })
  const stop = vi.fn()
  const off = m.beforePageExit(stop)
  try {
    await m.leavePage("/claim")
    return {
      asked: confirm.mock.calls.length > 0,
      stopped: stop.mock.calls.length > 0,
      left: assign.mock.calls.length > 0,
    }
  } finally {
    off()
    confirm.mockRestore()
    vi.unstubAllGlobals()
  }
}

/** An operation that runs until `finish()`, with its submit boundary tracked like a real flow. */
async function start(operationId: string, flow: "send" | "withdraw" = "withdraw") {
  let done!: Promise<void>
  await act(async () => {
    done = m.runOperation(
      m.session,
      m.flowCancelled(m.session.page.platform),
      { operationId, flow, summary: "$25" },
      (op) => {
        saveHash = op.sent
        const submission = m.trackSubmission(m.session.page.prover.progress, operationId)
        return new Promise<void>((resolve) => {
          finish = () => {
            submission.stop()
            resolve()
          }
        })
      },
    )
  })
  return () => done
}

describe("LeaveGuardMount", () => {
  it("lets the page go when nothing is proving", () => {
    expect(leave()).toBe(false)
    expect(fireEvent).not.toHaveBeenCalled()
  })

  it("raises the prompt while a proof runs and reports it with the flow", async () => {
    await start("op-1")
    expect(leave()).toBe(true)
    expect(fireEvent).toHaveBeenCalledWith("proving_leave_prompted", { flow: "withdraw" })
  })

  it("drops the prompt once the flow's record holds the tx hash", async () => {
    await start("op-2", "send")
    expect(leave()).toBe(true)
    await act(async () => {
      await saveHash?.("0x" + "ab".repeat(32))
      await m.session.page.prover.turn(async ({ stage }) =>
        stage(ProvingStage.Mining, "op-2", "0x" + "ab".repeat(32)),
      )
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(leave()).toBe(false)
  })

  it("lets the page go once another tab has taken over, even mid-proof", async () => {
    await start("op-4")
    expect(leave()).toBe(true)
    m.revoke()
    expect(leave()).toBe(false)
  })

  it("drops the prompt when the flow ends", async () => {
    const settled = await start("op-3")
    await act(async () => {
      finish?.()
      await settled()
    })
    finish = undefined
    expect(leave()).toBe(false)
  })

  it("asks before an exit the app starts mid-proof, and stops nothing when the user stays", async () => {
    await start("op-5")
    expect(await exit(false)).toEqual({ asked: true, stopped: false, left: false })
    expect(leave()).toBe(true)
  })

  it("stops the page's work once the user chooses to leave, and prompts no second time", async () => {
    await start("op-6")
    expect(await exit(true)).toEqual({ asked: true, stopped: true, left: true })
    expect(leave()).toBe(false)
  })

  it("starts an exit without asking when nothing is proving", async () => {
    expect(await exit(true)).toEqual({ asked: false, stopped: true, left: true })
  })
})
