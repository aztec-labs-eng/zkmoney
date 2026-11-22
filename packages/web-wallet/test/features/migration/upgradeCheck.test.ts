// @vitest-environment node
import type { Failure } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import type { ResidualScan } from "../../../src/features/migration/residualProbe"
import {
  CHECK_RUN_MS,
  createUpgradeChecks,
  NOTHING_READ,
  upgradeCheckTransition,
  type UpgradeCheckEvent,
  type UpgradeCheckRecord,
} from "../../../src/features/migration/upgradeCheck"

const down: Failure = { code: "timeout" }
const unread: Failure = { code: "unknown", detail: "manifest" }
const later: Failure = { code: "unknown", detail: "node" }
const scan = { residuals: [{ incomplete: false }] } as unknown as ResidualScan
const partial = { residuals: [{ incomplete: true }] } as unknown as ResidualScan

const checking = (run: number, failure?: Failure, since = 0): UpgradeCheckRecord => ({
  check: { run, since, handle: "taga", state: "checking", ...(failure && { failure }) },
})
const answered = (run: number, found = scan): UpgradeCheckRecord => ({
  scan: found,
  check: {
    run,
    since: 0,
    handle: "taga",
    state: "answered",
    answer: { ...NOTHING_READ, probeIncomplete: found === partial },
  },
})
const failed = (run: number, failure = down): UpgradeCheckRecord => ({
  check: { run, since: 0, handle: "taga", state: "failed", failure },
})
const begin = (n: number, woken: boolean, at = 50, handle = "taga"): UpgradeCheckEvent => ({
  type: "begin",
  run: n,
  at,
  woken,
  handle,
})
const answer = (n: number, found = scan): UpgradeCheckEvent => ({
  type: "answer",
  run: n,
  scan: found,
  read: NOTHING_READ,
})
const scanned = (n: number, found = partial): UpgradeCheckEvent => ({
  type: "scan",
  run: n,
  scan: found,
})
const choose = (choose: boolean): UpgradeCheckEvent => ({ type: "choose", choose })
const fail = (n: number, failure: Failure, quiet = false, at = 50): UpgradeCheckEvent => ({
  type: "fail",
  run: n,
  at,
  failure,
  quiet,
})

describe("upgradeCheckTransition", () => {
  it.each<[string, UpgradeCheckRecord, UpgradeCheckEvent, UpgradeCheckRecord | undefined]>([
    ["1: the first run begins", {}, begin(1, false, 10), checking(1, undefined, 10)],
    [
      "2: a wake drops the answer, keeping its scan",
      answered(1),
      begin(2, true),
      { scan, ...checking(2, undefined, 50) },
    ],
    ["2: a wake keeps the failure", failed(1), begin(2, true), checking(2, down, 50)],
    [
      "2: a wake under another name drops the scan",
      answered(1),
      begin(2, true, 50, "tagb"),
      { check: { run: 2, since: 50, handle: "tagb", state: "checking" } },
    ],
    ["3: a retry goes on checking", checking(1, unread), begin(2, false), checking(2, unread)],
    ["3: a retry keeps the failure shown", failed(1), begin(2, false), failed(2)],
    ["4: an answered check never retries", answered(1), begin(2, false), undefined],
    ["a begin no newer than the run", checking(2), begin(2, true), undefined],
    ["5: the run answers with its scan", checking(1), answer(1), answered(1)],
    ["5: an incomplete scan", checking(1), answer(1, partial), answered(1, partial)],
    [
      "5: the run answers with what it read past the probe",
      checking(1),
      { ...answer(1), read: { ...NOTHING_READ, quoteFailed: true } } as UpgradeCheckEvent,
      {
        scan,
        check: {
          run: 1,
          since: 0,
          handle: "taga",
          state: "answered",
          answer: { ...NOTHING_READ, quoteFailed: true, probeIncomplete: false },
        },
      },
    ],
    [
      "the probe's scan shows while the run reads on",
      checking(1),
      scanned(1),
      { scan: partial, ...checking(1) },
    ],
    ["a replaced run's scan", checking(2), scanned(1), undefined],
    ["a scan once the run failed", failed(1), scanned(1), undefined],
    [
      "a run's move drops the answer, keeping its scan",
      answered(1),
      { type: "moved" },
      { scan, ...checking(2) },
    ],
    [
      "a run's move drops the run in flight, keeping its failure",
      checking(1, unread),
      { type: "moved" },
      checking(2, unread),
    ],
    ["a run's move before any check", {}, { type: "moved" }, undefined],
    ["the dropped run's answer", checking(2), answer(1), undefined],
    ["6: a replaced run's answer", checking(2), answer(1), undefined],
    ["6: a replaced run's failure", checking(2), fail(1, down), undefined],
    ["7: a second answer", answered(1), answer(1, partial), undefined],
    ["7: a failure after the answer", answered(1), fail(1, down), undefined],
    [
      "8: an unread manifest within the bound",
      checking(1),
      fail(1, unread, true, CHECK_RUN_MS - 1),
      checking(1, unread),
    ],
    [
      "8: an unread manifest past the bound",
      checking(1),
      fail(1, unread, true, CHECK_RUN_MS),
      failed(1, unread),
    ],
    ["9: any other failure", checking(1), fail(1, down), failed(1)],
    ["10: a failed run fails again", failed(1), fail(1, later, true), failed(1, later)],
    [
      "11: the lock read fails",
      answered(1),
      { type: "lock", failure: down },
      { ...answered(1), lockFailure: down },
    ],
    ["12: the lock reads", { ...answered(1), lockFailure: down }, { type: "lock" }, answered(1)],
    ["13: boot chooses", checking(1), choose(true), { ...checking(1), choice: true }],
    ["14: the first choice stands", { ...checking(1), choice: true }, choose(true), undefined],
    [
      "15: 1 Choose leaves the screen",
      { ...checking(1), choice: true },
      choose(false),
      { ...checking(1), choice: false },
    ],
    ["16: it never comes back", { ...checking(1), choice: false }, choose(true), undefined],
  ])("%s", (_, before, event, after) => {
    expect(upgradeCheckTransition(before, event)).toEqual(after)
  })

  it("begins only a run the Transition starts", () => {
    const checks = createUpgradeChecks()
    const run = checks.begin(0, true, "taga")
    expect(run).toBe(1)
    checks.answer(run!, scan, NOTHING_READ)
    expect(checks.begin(10, false, "taga")).toBeUndefined()
    expect(checks.view.get()).toEqual(answered(1))
  })
})
