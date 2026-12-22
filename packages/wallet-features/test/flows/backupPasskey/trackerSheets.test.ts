// @vitest-environment node
import { describe, expect, it } from "vitest"
import {
  delayedLine,
  trackerSteps,
  type StepLine,
} from "../../../src/flows/backupPasskey/addTracker"
import {
  doneKeys,
  payFigures,
  pricedTip,
  signFacts,
} from "../../../src/flows/backupPasskey/addSheets"
import type { BackupFailure } from "../../../src/flows/backupPasskey/backupFailure"
import type { BackupScreen, Tracked } from "../../../src/flows/backupPasskey/backupScreen"
import { failedLine } from "../../../src/flows/backupPasskey/addTracker"
import { finishSheet, type FinishSteps } from "../../../src/flows/backupPasskey/finishSheet"

type Finish = Extract<BackupScreen, { id: "finish" }>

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
const finish = { approving: false, declined: false, paused: false, linkExpiring: false }
const moving = (progress: Partial<Tracked["progress"]>, over: Partial<Finish> = {}): Finish => {
  const tracked = at(4, "moving")
  return {
    id: "finish",
    ...tracked,
    progress: { ...tracked.progress, ...progress },
    ...finish,
    ...over,
  }
}
const c7 = moving({}, { ask: "retry", declined: true, failure: closed })
const pausedMove = moving({}, { ask: "retry", paused: true })

function trackerOf(screen: Finish) {
  const sheet = finishSheet(screen)
  const steps: FinishSteps = "steps" in sheet ? sheet.steps : {}
  if (steps.rows) throw new Error("the sheet shows the move's rows")
  return trackerSteps(screen, steps.line, steps.prompt)
}
function rowsOf(screen: Finish) {
  const sheet = finishSheet(screen)
  if (!("steps" in sheet) || !sheet.steps.rows) throw new Error(`no rows on ${sheet.kind}`)
  return sheet.steps
}
const current = (screen: Tracked, line?: StepLine) =>
  trackerSteps(screen, line).rows.findIndex((row) => row.state === "current")

describe("the add's tracker", () => {
  it.each<[string, boolean, () => ReturnType<typeof trackerSteps>]>([
    ["A5 waits", false, () => trackerSteps(at(3, "funded"))],
    ["C6 waits", false, () => trackerSteps(at(3, "funded"), delayedLine({}))],
    ["a failed read", true, () => trackerSteps({ ...at(2, "publish"), failure: unknown })],
    [
      "a failed read checked again",
      false,
      () => trackerSteps({ ...at(2, "publish"), failure: unknown, checking: true }),
    ],
    ["a paused move", true, () => trackerOf(pausedMove)],
    ["C7 asking again", false, () => trackerOf({ ...c7, busy: true })],
  ])("%s: the current step failed = %s", (_, failed, read) => {
    const rows = read().rows.filter((row) => row.state === "current")
    expect(rows).toHaveLength(1)
    expect(rows[0]!.failed === true).toBe(failed)
  })

  it("announces a failure on the step, and a delay once rather than its minute count", () => {
    const delayed = at(3, "funded")
    const twoMinutes = trackerSteps(delayed, delayedLine({ checkedAgoMs: 120_000 }))
    const threeMinutes = trackerSteps(delayed, delayedLine({ checkedAgoMs: 180_000 }))
    expect(twoMinutes.rows[2]!.detail).not.toBe(threeMinutes.rows[2]!.detail)
    expect(twoMinutes.announce).toBeDefined()
    expect(twoMinutes.announce).toBe(threeMinutes.announce)
    const failed = trackerSteps({ ...delayed, failure: unknown }, delayedLine({}))
    expect(failed.announce).toBe(failed.rows[2]!.detail)
    expect(trackerSteps(delayed).announce).toBeUndefined()
  })

  it.each<[2 | 3 | 4, Tracked["progress"]["stage"]]>([
    [2, "sign"],
    [2, "publish"],
    [2, "pay"],
    [3, "landing"],
    [3, "funded"],
    [3, "final"],
    [4, "installing"],
    [4, "moving"],
  ])("tracks step %s while %s as the current of the same four rows", (step, stage) => {
    expect(trackerSteps(at(step, stage)).rows).toHaveLength(4)
    expect(current(at(step, stage))).toBe(step - 1)
  })

  it("adds a line to step 4's row on the wait once the move is already approved", () => {
    expect(trackerSteps(at(3, "funded")).rows[3]!.detail).toBeUndefined()
    const automatic = {
      ...at(3, "funded"),
      progress: { step: 3, stage: "funded", automatic: true },
    }
    expect(trackerSteps(automatic as Tracked).rows[3]!.detail).toBeDefined()
  })

  it("names on the paid step what left the balance", () => {
    const paid = { sent: (20551n * DAI) / 10000n, credited: (15004n * DAI) / 10000n }
    expect(trackerSteps(at(3, "funded")).rows[1]!.detail).toBeUndefined()
    expect(trackerSteps({ ...at(3, "funded"), paid }).rows[1]!.detail).toBeDefined()
  })
})

describe("step 4's sheet", () => {
  const read = [
    { kind: "links", count: 1, state: "done" },
    { kind: "main", state: "confirming" },
    { kind: "savings", state: "next" },
  ] as const

  it("shows the move's rows once they are read, leaving the ask to the button", () => {
    const moved = { included: 1, total: 2 }
    const asking = moving({ rows: read, moved }, { ask: "approve" })
    expect(finishSheet(asking).kind).toBe("approve")
    const { rows } = rowsOf(asking)
    expect(rows.map((row) => row.kind)).toEqual(["links", "main", "savings"])
    expect(rows.map((row) => row.line)).toEqual([undefined, "confirming", undefined])
    const lines = rowsOf({ ...asking, approving: true }).rows.map((row) => row.line)
    expect(lines).toEqual([undefined, "confirming", "preparing"])
    expect(trackerOf(moving({ moved }, { ask: "approve" })).rows).toHaveLength(4)
    expect(finishSheet(moving({ rows: read, moved }, { delay: "uses" })).kind).toBe("delayed")
  })

  it("offers Close on the working step only once no approval is left", () => {
    const toCome = [
      { kind: "main", state: "confirming" },
      { kind: "savings", state: "todo" },
    ] as const
    const working = (screen: Finish) => {
      const sheet = finishSheet(screen)
      if (sheet.kind !== "working") throw new Error(`not working: ${sheet.kind}`)
      return sheet
    }
    expect(working(moving({ rows: toCome, moved: { included: 1, total: 2 } }))).toMatchObject({
      closes: false,
      left: 1,
    })
    expect(working(moving({ rows: toCome, moved: { included: 0, total: 3 } }))).toMatchObject({
      closes: false,
      left: 3,
    })
    const sent = moving({ rows: toCome, moved: { included: 0, total: 2 }, out: 1 })
    expect(working(sent)).toMatchObject({ closes: false, left: 1 })
    const links = [
      { kind: "links", count: 2, state: "next" },
      { kind: "funds", state: "todo" },
    ] as const
    const waiting = moving({ rows: links, refunds: { landed: 0, total: 2 } })
    expect(working(waiting)).toMatchObject({ closes: false, left: "several" })
    const expiring = working({ ...waiting, linkExpiring: true })
    expect(expiring.closes).toBe(true)
    expect(rowsOf({ ...waiting, linkExpiring: true }).rows.map((row) => row.line)).toEqual([
      "linkExpiring",
      undefined,
    ])
    const confirming = [
      { kind: "main", state: "done" },
      { kind: "savings", state: "confirming" },
    ] as const
    expect(working(moving({ rows: confirming, moved: { included: 2, total: 2 } })).closes).toBe(
      true,
    )
  })

  it("warns under the rows while a closed prompt or a pause holds the move, no row working", () => {
    const rows = [
      { kind: "main", state: "confirming" },
      { kind: "savings", state: "next" },
    ] as const
    const held = moving({ rows }, { ask: "retry" })
    const declined = rowsOf({ ...held, declined: true, failure: closed })
    expect(finishSheet({ ...held, declined: true, failure: closed }).kind).toBe("held")
    expect(declined.warning).toBe(failedLine(closed).detail)
    expect(declined.rows.map((row) => row.state)).toEqual(["todo", "todo"])
    expect(declined.rows.map((row) => row.line)).toEqual(["confirming", undefined])
    const paused = rowsOf({ ...held, paused: true })
    expect(paused.warning).toBeDefined()
    expect(paused.rows.some((row) => row.state === "current")).toBe(false)
    expect(rowsOf({ ...held, paused: true, failure: unknown }).warning).toBe(
      failedLine(unknown).detail,
    )
  })

  it("notes under the move's rows that the network confirms the backup again", () => {
    const rows = [{ kind: "main", state: "next" }] as const
    expect(rowsOf(moving({ rows }, { ask: "approve" })).relanding).toBe(false)
    expect(rowsOf(moving({ rows, relanding: true }, { ask: "approve" })).relanding).toBe(true)
  })

  it("moves the funds with nothing to approve once the backup is confirmed", () => {
    const rows = [
      { kind: "links", count: 1, state: "done" },
      { kind: "main", state: "next" },
      { kind: "savings", state: "todo" },
    ] as const
    const automatic = moving({ rows, automatic: true, asks: 0 })
    expect(finishSheet(automatic).kind).toBe("automatic")
    expect(current(automatic)).toBe(3)
    const asks = moving({ rows, automatic: true, asks: 1 }, { ask: "approve" })
    expect(finishSheet(asks).kind).toBe("approve")
  })
})

describe("the sign, pay and done sheets", () => {
  it("names where the backup is saved only on a resume, not on a fresh attempt", () => {
    const manager = "iCloud Keychain"
    const sign = { id: "approve", ...at(2, "sign"), savedIn: { manager } } as const
    expect(signFacts({ ...sign, savedJustNow: true }).savedDetail).not.toContain(manager)
    expect(signFacts(sign).savedDetail).toContain(manager)
  })

  it("names the approving passkey by its manager, which the browser's prompt shows", () => {
    const approver = "This Mac"
    const approverManager = "iCloud Keychain"
    const sign = { id: "approve", ...at(2, "sign"), approver } as const
    expect(signFacts({ ...sign, approverManager }).signer).toBe(approverManager)
    expect(signFacts(sign).signer).toBe(approver)
  })

  it("prices a send already going out with the tip its plan saved", () => {
    const tip = (4n * DAI) / 10n
    const plan = {
      address: "0x2b",
      fundingAmount: (2n * DAI + tip).toString(),
      proverTip: tip.toString(),
      deposited: ((18n * DAI) / 10n).toString(),
      credited: ((14n * DAI) / 10n).toString(),
      approvals: 1,
      moves: 2,
    }
    const opened = pricedTip({ sending: true, chose: false, plan, chosen: 0n })
    expect(opened).toBe(tip)
    expect(payFigures(plan, opened).funding).toBe(2n * DAI + tip)
    expect(payFigures(plan, opened).cost.total).toBe(240n)
    expect(pricedTip({ sending: true, chose: true, plan, chosen: 0n })).toBe(0n)
  })

  it("lists the sign-up key and the backup the key read predates", () => {
    const signUp = { pubkeyHex: "aa", role: "sign-up" as const, signsHere: true }
    const done = { id: "done", keys: [signUp] } as const
    expect(doneKeys({ ...done, unlisted: { savedIn: { securityKey: true } } })).toHaveLength(2)
    expect(
      doneKeys({ ...done, keys: [signUp, { ...signUp, pubkeyHex: "bb", role: "backup" }] }),
    ).toHaveLength(2)
    expect(doneKeys({ id: "done", keys: [] })).toHaveLength(1)
  })
})
