import type { Failure } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import type { MigrationSourceQuote } from "@obsidion/sdk"
import type { HistoricResidualSummary } from "../../../src/features/migration/historicResiduals"
import type { ResidualScan } from "../../../src/features/migration/residualProbe"
import {
  NOTHING_READ,
  type CheckReads,
  type UpgradeCheckRecord,
} from "../../../src/features/migration/upgradeCheck"
import {
  checkFacts,
  NO_RUN,
  readNothing,
  sameMountFacts,
  selectUpgradeStatus,
  upgradeFacts,
  type CheckFacts,
  type CheckMount,
  type MountFacts,
  type RunFacts,
} from "../../../src/features/migration/upgradeState"

// Every check answered with nothing to do, on the metadata flow.
const settled: CheckFacts & RunFacts = {
  metadataFlow: true,
  scanned: true,
  recordChecked: true,
  movable: [],
  probeIncomplete: false,
  quoteFailed: false,
  resuming: false,
  registration: { needed: false },
  railPending: false,
  railUnread: false,
  named: true,
  probed: true,
  registeredHere: undefined,
  checkFailed: false,
  holdingsMissing: false,
  runActive: false,
  sourceFollowed: false,
  followingRun: false,
  phase: undefined,
  losesTransaction: false,
}

const derive = (over: Partial<CheckFacts & RunFacts>) =>
  selectUpgradeStatus({ ...settled, ...over })

describe("selectUpgradeStatus", () => {
  it.each<[string, Partial<CheckFacts & RunFacts>, string]>([
    ["every check answered with nothing to do", {}, "none"],
    [
      "off the metadata flow, a complete scan settles",
      { metadataFlow: false, registration: undefined },
      "none",
    ],
    // Holds with no bound (ZKM-2113): each reads checking.
    ["the probe has not answered", { probed: false, scanned: false }, "checking"],
    ["the probe read nothing", { scanned: false }, "checking"],
    ["the sponsored rail is unread", { railPending: undefined, railUnread: true }, "checking"],
    ["the registration check has not answered", { registration: undefined }, "checking"],
    ["an old version's quote has not answered", { movable: [undefined] }, "checking"],
    ["this browser's registrations are unread", { railPending: true }, "checking"],
    [
      "a movable source waits for the saved runs",
      { movable: [true], recordChecked: false },
      "checking",
    ],
    [
      "this browser does not hold the registration",
      { railPending: true, registeredHere: false },
      "finishing",
    ],
    ["this browser holds the registration", { railPending: true, registeredHere: true }, "none"],
    [
      "a nameless account has no registration to finish",
      { railPending: true, named: false },
      "none",
    ],
    ["an old version holds funds to move", { movable: [true] }, "offered"],
    ["the registration needs its update", { registration: { needed: true } }, "offered"],
    [
      "a saved run resumes before the saved runs are read",
      { resuming: true, recordChecked: false },
      "offered",
    ],
    ["an old version was read in part", { probeIncomplete: true }, "failed"],
    ["a quote failed", { quoteFailed: true }, "failed"],
    ["the registration check failed", { registration: { failed: true } }, "failed"],
    ["the holdings are unread", { holdingsMissing: true }, "failed"],
    ["a failed check is never offered over", { checkFailed: true, movable: [true] }, "failed"],
    ["a run the boot follows", { followingRun: true, checkFailed: true }, "running"],
    [
      "a run that waits for the user",
      { resuming: true, phase: "needsApproval", followingRun: true },
      "stopped",
    ],
    ["a sent run that waits for nobody", { resuming: true, phase: "arriving" }, "offered"],
  ])("%s reads %s", (_, over, state) => {
    expect(derive(over).status.state).toBe(state)
  })

  it("shows a followed run as arriving, and its own or a stopped run at its phase", () => {
    expect(derive({ followingRun: true }).status.phase).toBe("arriving")
    expect(derive({ runActive: true, phase: "broadcasting" }).status.phase).toBe("broadcasting")
    expect(derive({ resuming: true, phase: "needsApproval" }).status.phase).toBe("needsApproval")
  })

  it("hides the stop a running upgrade retries, whether started here or followed", () => {
    for (const run of [{ runActive: true }, { sourceFollowed: true, followingRun: true }]) {
      const retry = derive({ ...run, phase: "needsAttention" })
      expect(retry.retrying).toBe(true)
      expect(retry.status.phase).toBeUndefined()
    }
  })

  it("waits for the user only while no run of its own goes on", () => {
    expect(derive({ resuming: true, phase: "needsApproval" }).waiting).toBe("needsApproval")
    expect(
      derive({ resuming: true, phase: "needsApproval", runActive: true }).waiting,
    ).toBeUndefined()
    expect(
      derive({ resuming: true, phase: "needsApproval", sourceFollowed: true }).waiting,
    ).toBeUndefined()
  })

  it("marks the registration and keeps the tab only on the metadata flow", () => {
    expect(derive({ registration: { needed: true } }).status.registration).toBe(true)
    expect(derive({ railPending: true, registeredHere: false }).status.registration).toBe(true)
    expect(derive({ resuming: true, metadataFlow: false }).status.registration).toBe(false)
    expect(derive({ runActive: true, losesTransaction: true }).status.keepOpen).toBe(true)
    expect(
      derive({ runActive: true, losesTransaction: true, metadataFlow: false }).status.keepOpen,
    ).toBeUndefined()
  })
})

describe("checkFacts", () => {
  const portal = "0x" + "0a".repeat(20)
  const frozen = {
    tuple: { portal },
    balance: 5n,
    frozen: true,
    sweptDeposits: 0,
    awaitingFreeze: false,
    awaitingFeature: false,
  } as unknown as HistoricResidualSummary
  const quoted = (movable: bigint) =>
    new Map([[portal, { movable, stranded: 0n, waiting: 0n } as MigrationSourceQuote]])
  const record = (
    read: Partial<CheckReads> = {},
    residual = frozen,
    state: "answered" | "checking" = "answered",
  ): UpgradeCheckRecord => ({
    scan: { residuals: [residual] } as unknown as ResidualScan,
    check:
      state === "answered"
        ? {
            run: 1,
            since: 0,
            handle: undefined,
            state,
            answer: { ...NOTHING_READ, probeIncomplete: false, ...read },
          }
        : { run: 1, since: 0, handle: undefined, state },
  })

  it.each<[string, UpgradeCheckRecord, Partial<CheckMount>, Partial<CheckFacts>]>([
    ["a source with funds a run moves", record({ quotes: quoted(5n) }), {}, { movable: [true] }],
    ["a source no batch affords", record({ quotes: quoted(0n) }), {}, { movable: [false] }],
    ["a source the check could not quote", record(), {}, { movable: [undefined] }],
    [
      "a source a run already moves",
      record({ quotes: quoted(5n) }),
      { followed: [portal] },
      { movable: [false] },
    ],
    [
      "off the metadata flow",
      record({ quotes: quoted(5n) }),
      { metadataFlow: false },
      { movable: [false] },
    ],
    [
      "a source awaiting its freeze",
      record({ quotes: quoted(5n) }, { ...frozen, awaitingFreeze: true }),
      {},
      { movable: [false] },
    ],
    [
      "the check's failed reads",
      record({ quoteFailed: true, registration: { failed: true } }),
      {},
      { quoteFailed: true, registration: { failed: true } },
    ],
    [
      "a re-check, its last scan unquoted",
      record({ quotes: quoted(5n) }, frozen, "checking"),
      {},
      { scanned: false, movable: [undefined] },
    ],
  ])("reads %s", (_, checked, mount, facts) => {
    expect(checkFacts(checked, { ...NO_RUN, metadataFlow: true, ...mount })).toMatchObject(facts)
  })
})

describe("upgradeFacts", () => {
  const down: Failure = { code: "timeout" }
  const locked: Failure = { code: "account.locked" }
  const check = (
    state: "checking" | "answered" | "failed",
    failure = down,
  ): UpgradeCheckRecord => ({
    check:
      state === "answered"
        ? {
            run: 1,
            since: 0,
            handle: undefined,
            state,
            answer: { ...NOTHING_READ, probeIncomplete: true },
          }
        : { run: 1, since: 0, handle: undefined, state, failure },
  })

  it.each<[string, UpgradeCheckRecord, Partial<MountFacts>, Partial<CheckFacts & RunFacts>]>([
    ["no run yet", {}, {}, { scanned: false, probed: false, checkFailed: false }],
    ["an answer", check("answered"), {}, { scanned: true, probed: true, probeIncomplete: true }],
    [
      "a quiet failure, still checking",
      check("checking"),
      {},
      { scanned: false, checkFailed: false },
    ],
    ["a failed check", check("failed"), {}, { scanned: false, checkFailed: true }],
    ["a failed lock read", { ...check("answered"), lockFailure: down }, {}, { checkFailed: true }],
    [
      "an old version's holdings left unread",
      {
        check: {
          run: 1,
          since: 0,
          handle: undefined,
          state: "answered",
          answer: { ...NOTHING_READ, probeIncomplete: false, holdingsMissing: true },
        },
      },
      {},
      { holdingsMissing: true },
    ],
    ["a failed run", check("answered"), { runFailed: true }, { checkFailed: true }],
  ])("reads %s", (_, record, mount, facts) => {
    expect(upgradeFacts(record, { ...NO_RUN, ...mount })).toMatchObject(facts)
  })

  it("reads nothing from a check the locked wallet failed, until a re-check reads", () => {
    expect(readNothing(check("failed", locked))).toBe(true)
    expect(readNothing(check("checking", locked))).toBe(true)
    expect(readNothing(check("failed"))).toBe(false)
    expect(readNothing(check("answered"))).toBe(false)
  })

  it.each<[string, Partial<MountFacts>, Partial<MountFacts>, boolean]>([
    [
      "equal entries in new arrays",
      { followed: ["0x1", "0x2"] },
      { followed: ["0x1", "0x2"] },
      true,
    ],
    ["another entry", { followed: ["0x1"] }, { followed: ["0x2"] }, false],
    ["another length", { followed: ["0x1"] }, { followed: ["0x1", "0x2"] }, false],
    ["another phase", { phase: "arriving" }, {}, false],
    ["another flag", { runFailed: true }, {}, false],
  ])("compares the run's facts: %s", (_, a, b, same) => {
    expect(sameMountFacts({ ...NO_RUN, ...a }, { ...NO_RUN, ...b })).toBe(same)
  })
})
