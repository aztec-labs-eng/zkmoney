/**
 * Which button each tracker screen offers for its props and what it runs, and what only the page
 * shows: one step counter, the idle pay button and each sheet's scroll. What the sheets show for
 * their props is in wallet-features' `trackerSheets.test.ts`.
 */
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { BackupFailure } from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import type {
  BackupActions,
  BackupScreen,
  Tracked,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import trackerCopy from "@obsidion/wallet-features/backupPasskey/screens/AddTracker/AddTracker.copy"
import { AddingScreen } from "../../../src/ui/backupPasskey/screens/AddingScreen/AddingScreen"
import { ApproveScreen } from "../../../src/ui/backupPasskey/screens/ApproveScreen/ApproveScreen"
import { DoneScreen } from "../../../src/ui/backupPasskey/screens/DoneScreen/DoneScreen"
import { FinishScreen } from "../../../src/ui/backupPasskey/screens/FinishScreen/FinishScreen"
import { PLAN } from "../../support/backupAdd"
import { openTestSession } from "../../support/session"
import { closeTestSession, pageRoot } from "../../support/page"

const DAI = 10n ** 18n
const at = (step: 2 | 3 | 4, stage: Tracked["progress"]["stage"]): Tracked => ({
  progress: { step, stage },
  busy: false,
  checking: false,
  canCancel: step === 2,
})
const unknown: BackupFailure = {
  kind: "unknown",
  step: "resume",
  charged: "funding",
  leftover: false,
  error: new Error("rpc"),
}
const closed: BackupFailure = {
  kind: "declined",
  step: "move",
  charged: "funding",
  leftover: false,
}
const PAY = {
  plan: PLAN,
  sent: 2n * DAI,
  fees: (6n * DAI) / 10n,
  credited: (14n * DAI) / 10n,
  address: "0x2b",
  approvals: 1,
  refunds: 0,
  moves: 1,
}
const finish = { approving: false, declined: false, paused: false, linkExpiring: false }
const failedRead: BackupScreen = { id: "approve", ...at(2, "publish"), failure: unknown }
const c7: BackupScreen = {
  id: "finish",
  ...at(4, "moving"),
  ...finish,
  ask: "retry",
  declined: true,
  failure: closed,
}
const pausedMove: BackupScreen = {
  id: "finish",
  ...at(4, "moving"),
  ...finish,
  ask: "retry",
  paused: true,
}
/** Step 4 while the move runs, with `progress` over it. */
const moving = (progress: Partial<Tracked["progress"]>): Tracked => {
  const tracked = at(4, "moving")
  return { ...tracked, progress: { ...tracked.progress, ...progress } }
}

let root: Root | undefined
let container: HTMLDivElement

function unmount() {
  if (!root) return
  act(() => root!.unmount())
  container.remove()
  root = undefined
  closeTestSession()
}

function render(screen: BackupScreen) {
  unmount()
  // The pay step quotes its speed on the session's wallet; a test session has none built.
  openTestSession()
  const actions = new Proxy({} as Record<string, () => void>, {
    get: (fns, name: string) => (fns[name] ??= vi.fn()),
  }) as unknown as BackupActions
  container = document.createElement("div")
  document.body.appendChild(container)
  const at = pageRoot(container)
  root = at
  act(() => {
    switch (screen.id) {
      case "approve":
        return at.render(<ApproveScreen screen={screen} actions={actions} />)
      case "adding":
        return at.render(<AddingScreen screen={screen} actions={actions} />)
      case "finish":
        return at.render(<FinishScreen screen={screen} actions={actions} />)
      case "done":
        return at.render(<DoneScreen screen={screen} actions={actions} />)
      default:
        throw new Error(`no tracker screen ${screen.id}`)
    }
  })
  return actions
}

const tap = (testId: string) =>
  act(() => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click())
const texts = (selector: string) =>
  [...container.querySelectorAll(selector)].map((node) => node.textContent)
const labels = () => texts(".zkm-step-tracker__step-label")
afterEach(unmount)

describe("the tracker screens", () => {
  it.each<[string, BackupScreen, string, keyof BackupActions]>([
    ["A4 approves", { id: "approve", ...at(2, "sign") }, "backup-approve", "approve"],
    ["A4 asks to cancel", { id: "approve", ...at(2, "sign") }, "backup-cancel", "askCancel"],
    [
      "the pay step pays",
      { id: "approve", ...at(2, "pay"), pay: PAY },
      "backup-fund-continue",
      "fund",
    ],
    ["a failed read before paying checks again", failedRead, "backup-watch-retry", "check"],
    [
      "A5 closes",
      { id: "adding", ...at(3, "funded"), timing: { leftMs: 1 } },
      "backup-close",
      "close",
    ],
    [
      "C6 checks again",
      { id: "adding", ...at(3, "funded"), delay: "late" },
      "backup-check-again",
      "check",
    ],
    [
      "A6 approves the last step",
      { id: "finish", ...at(4, "moving"), ...finish, ask: "approve" },
      "backup-move-approve",
      "approveMove",
    ],
    ["C7 asks again", c7, "backup-move-retry", "retryMove"],
    ["a paused move tries again", pausedMove, "backup-move-retry", "retryMove"],
    [
      "step 4 held on the sponsor's uses checks again",
      { id: "finish", ...at(4, "moving"), ...finish, delay: "uses" },
      "backup-check-again",
      "check",
    ],
    ["A7 finishes", { id: "done", keys: [], unlisted: {} }, "backup-done", "finish"],
  ])("%s", (_, screen, testId, action) => {
    const actions = render(screen)
    tap(testId)
    expect(actions[action]).toHaveBeenCalledTimes(1)
  })

  it("shows no tracker on the approval itself", () => {
    render({ id: "approve", ...at(2, "sign") })
    expect(labels()).toHaveLength(0)
    expect(steps()).toEqual([])
  })

  const counted = new RegExp(trackerCopy.progress.replace("{step}", "\\d"), "g")
  const counters = () => container.textContent?.match(counted) ?? []
  /** The step each counter on the sheet names. */
  const steps = () => counters().map((counter) => counter.match(/\d/)![0])
  const row = { kind: "main", state: "next" } as const

  it.each<[string, BackupScreen]>([
    ["B6 approving", { id: "approve", ...at(2, "sign") }],
    ["the address publishing", { id: "approve", ...at(2, "publish") }],
    ["B8 paying", { id: "approve", ...at(2, "pay"), pay: PAY }],
    [
      "B9 waiting",
      { id: "adding", ...at(3, "funded"), progress: { step: 3, stage: "funded", automatic: true } },
    ],
    ["a resume finishing on this device", { id: "adding", ...at(3, "final") }],
    ["the move's rows", { id: "finish", ...moving({ rows: [row] }), ...finish, ask: "approve" }],
    ["B10", { id: "finish", ...moving({ rows: [row], automatic: true, asks: 0 }), ...finish }],
  ])("%s counts its step on the tracker only", (_, screen) => {
    render(screen)
    const { step } = (screen as Tracked).progress
    const tracked = texts(".zkm-step-tracker__progress").filter((progress) => progress !== "")
    expect(counters()).toEqual(tracked)
    expect(steps()).toEqual(tracked.map(() => String(step)))
  })

  it("shows B8 while the payment is readied: the tracker's step its one indicator, the button idle", () => {
    for (const stage of ["publish", "pay"] as const) {
      render({ id: "approve", ...at(2, stage), sipa: "0x2b" })
      // B8's button, not yet payable.
      const pay = container.querySelector<HTMLButtonElement>('[data-testid="backup-fund-continue"]')
      expect(pay?.disabled).toBe(true)
      // A todo row's ring is drawn empty; only the current step's turns.
      for (const spinner of container.querySelectorAll(".zkm-spinner-icon"))
        expect(spinner.closest('[aria-current="step"]')).not.toBeNull()
    }
  })

  it("opens each of step 2's sheets at the top of the card, and keeps the scroll within one", () => {
    const actions = render({ id: "approve", ...at(2, "sign") })
    container.classList.add("ww-modal")
    const show = (screen: Extract<BackupScreen, { id: "approve" }>, scrolled: number) => {
      container.scrollTop = scrolled
      act(() => root!.render(<ApproveScreen screen={screen} actions={actions} />))
    }
    show({ id: "approve", ...at(2, "publish") }, 120)
    expect(container.scrollTop).toBe(0)
    show({ id: "approve", ...at(2, "pay"), pay: PAY }, 120)
    expect(container.scrollTop).toBe(0)
    show({ id: "approve", ...at(2, "pay"), pay: PAY, busy: true }, 120)
    expect(container.scrollTop).toBe(120)
  })
})
