// @vitest-environment node
/** Which step, line and action each backup add record picks, and the figures its lines carry. */
import type { BackupRotationRecord, MoveChunkRecord } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import {
  approveCopy,
  attentionCopy,
  fundCopy,
  linksCopy,
  moveCopy,
  rotationSteps,
  stepDetail,
  stepIndex,
} from "../../../src/features/backupPasskey/backupPasskeyCopy"
import { createdRecord, sent, signedRecord } from "../../support/backupAdd"

/** The figures a line shows, in order. */
const figures = (line: string | undefined) => line?.match(/\d+/g) ?? []

const at = (phase: BackupRotationRecord["phase"], over: Partial<BackupRotationRecord> = {}) =>
  signedRecord({ phase, ...over })
const landing = sent()

const chunk = (state: MoveChunkRecord["state"]): MoveChunkRecord => ({
  token: "tok",
  amount: "1",
  state,
})
/** A move whose latest run planned `total` chunks, `included` of them mined. */
const moving = (included: number, total: number): Partial<BackupRotationRecord> => ({
  move: {
    runs: [
      {
        plannedAt: 1,
        m: total,
        depositBound: false,
        chunks: Array.from({ length: total }, (_, i) => chunk(i < included ? "mined" : "planned")),
      },
    ],
  },
})
/** Refunds of `total` links, `landed` of them mined. */
const refunding = (landed: number, total: number): Partial<BackupRotationRecord> => ({
  refunds: {
    links: Array.from({ length: total }, (_, i) => ({
      link: `link-${i}`,
      state: i < landed ? ("mined" as const) : ("planned" as const),
    })),
  },
})

describe("stepIndex", () => {
  it("puts each phase on its step, a published record on Fund only once a funding may land", () => {
    expect(stepIndex(createdRecord())).toBe(1)
    expect(stepIndex(at("signed"))).toBe(2)
    expect(stepIndex(at("published"))).toBe(2)
    expect(stepIndex(at("published", landing))).toBe(3)
    for (const phase of ["funded", "swept", "installed"] as const)
      expect(stepIndex(at(phase))).toBe(3)
    for (const phase of ["rerooted", "moved"] as const) expect(stepIndex(at(phase))).toBe(4)
  })

  it("counts every step done past the move", () => {
    expect(stepIndex(at("done"))).toBe(rotationSteps.length)
  })
})

describe("stepDetail", () => {
  it("has no line before the signature, for a published record with nothing landing, or once done", () => {
    expect(stepDetail(createdRecord())).toBeUndefined()
    expect(stepDetail(at("published"))).toBeUndefined()
    expect(stepDetail(at("done"))).toBeUndefined()
  })

  it("gives the signed, landing, funded, swept and installed steps lines of their own, none naming a wait", () => {
    const phases = ["signed", "funded", "swept", "installed"] as const
    const lines = [at("published", landing), ...phases.map((phase) => at(phase))].map(stepDetail)
    expect(new Set(lines).size).toBe(5)
    for (const line of lines) expect(line).not.toMatch(/minute|finaliz/i)
  })

  it("counts the refunds while one has yet to land, ahead of the move", () => {
    expect(figures(stepDetail(at("moved", { ...refunding(1, 2), ...moving(0, 3) })))).toEqual([
      "1",
      "2",
    ])
  })

  it("counts a move still sending, and says the same as no move once every chunk is in", () => {
    const noMove = stepDetail(at("moved"))
    expect(figures(stepDetail(at("moved", moving(1, 3))))).toEqual(["1", "3"])
    expect(stepDetail(at("moved", moving(3, 3)))).toBe(noMove)
    expect(stepDetail(at("rerooted", refunding(2, 2)))).toBe(noMove)
  })

  it("names the install for a rerooted record with no move and no refunds", () => {
    const install = stepDetail(at("rerooted"))
    expect(install).toBeDefined()
    expect(install).not.toBe(stepDetail(at("moved")))
  })
})

describe("approveCopy", () => {
  it("sets the approving passkey's name apart, and leaves the slots empty without one", () => {
    for (const line of [approveCopy.detail, approveCopy.declined]) {
      expect(line("Laptop")[1]).toBe("Laptop")
      expect(line()[1]).toBe("")
      expect(line()[2]).toBe("")
    }
    expect(approveCopy.detail("Laptop")).not.toEqual(approveCopy.declined("Laptop"))
    expect(approveCopy.detail()).not.toEqual(approveCopy.declined())
  })
})

describe("moveCopy.line", () => {
  it("counts the next refund from one, and has no count for a single link", () => {
    expect(figures(moveCopy.line(at("moved", refunding(0, 2))))).toEqual(["1", "2"])
    expect(figures(moveCopy.line(at("moved", refunding(0, 1))))).toEqual([])
  })

  it("counts the next part of a move in parts, and asks for the whole balance otherwise", () => {
    const whole = moveCopy.line(at("moved"))
    expect(figures(moveCopy.line(at("moved", moving(1, 3))))).toEqual(["2", "3"])
    expect(moveCopy.line(at("moved", moving(0, 1)))).toBe(whole)
    expect(whole).not.toBe(moveCopy.line(at("moved", refunding(0, 1))))
  })
})

describe("linksCopy", () => {
  it("counts several links and names a single one", () => {
    expect(figures(linksCopy(3))).toEqual(["3"])
    expect(figures(linksCopy(1))).toEqual([])
  })
})

describe("fundCopy.approvalsValue", () => {
  it("counts the approvals now and the moves, and the refunds between them when there are any", () => {
    expect(fundCopy.approvalsValue(1, 2)).toBe(fundCopy.approvalsValue(1, 2, 0))
    expect(figures(fundCopy.approvalsValue(1, 2))).toEqual(["1", "2"])
    expect(figures(fundCopy.approvalsValue(1, 2, 3))).toEqual(["1", "3", "2"])
  })

  it("names one link apart from several", () => {
    const shape = (refunds: number) => fundCopy.approvalsValue(1, 2, refunds).replace(/\d+/g, "#")
    expect(shape(1)).not.toBe(shape(2))
    expect(shape(2)).toBe(shape(3))
  })
})

describe("attentionCopy", () => {
  const parked = (suspended: BackupRotationRecord["phase"], over = {}) =>
    at("attention", { attention: "route", suspended, ...over })

  it("offers a paused route a recheck, and the cancel only where the attempt may still drop", () => {
    expect(attentionCopy("route", parked("published", landing)).actions).toEqual([])
    expect(attentionCopy("route", parked("signed")).actions).toEqual(["checkAgain", "cancel"])
    expect(attentionCopy("route", parked("funded")).actions).toEqual(["checkAgain"])
  })

  it("offers a damaged record a fresh start and a paused move a retry, each with its own line", () => {
    const corrupt = attentionCopy("corrupt", at("attention"))
    const move = attentionCopy("move", at("attention"))
    expect(corrupt.actions).toEqual(["startOver"])
    expect(move.actions).toEqual(["retry"])
    const route = attentionCopy("route", parked("signed"))
    expect(new Set([corrupt.line, move.line, route.line]).size).toBe(3)
  })

  it("refuses a reason it does not know", () => {
    expect(() => attentionCopy("unknown" as never, at("attention"))).toThrow()
  })
})
