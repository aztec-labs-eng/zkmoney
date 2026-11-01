// @vitest-environment node
// The secure-name notice's read of the open registration's deposit on the rail.
import { describe, expect, it } from "vitest"
import { STUCK_SWEEP_MS, type SipaDeposit, type SipaProcessingState } from "@obsidion/front-core"
import {
  railStage,
  railStuckAt,
  railWaitOpenEnded,
} from "../../../../src/features/onboarding/SecureNameNoticeCard/railStage"
import { pendingRecord, SIPA } from "../../../support/registrationFixtures"

const record = pendingRecord()
const deposit = (over: Partial<SipaDeposit> = {}) =>
  ({ sipaAddress: SIPA, phase: "funded", startTime: Date.now(), ...over } as SipaDeposit)
const deposits = (...records: SipaDeposit[]) => ({ records, loaded: true, failed: false })
const capacity: SipaProcessingState = { reason: { kind: "capacity" } as never }
const none = () => undefined

describe("the rail stage", () => {
  it("is empty without a record, and without the record's deposit", () => {
    expect(railStage(null, deposits(deposit()), none)).toEqual({ deposit: null, shown: undefined })
    const other = deposit({ sipaAddress: "0x00000000000000000000000000000000000000ee" })
    expect(railStage(record, deposits(other), none).deposit).toBeNull()
  })

  it("names the reason a waiting sweep states, and none it keeps to itself", () => {
    const at = deposits(deposit())
    expect(railStage(record, at, () => capacity).shown).toBe(capacity)
    const quiet: SipaProcessingState = { reason: { kind: "unavailable" } as never }
    expect(railStage(record, at, () => quiet).shown).toBeUndefined()
  })

  it("reads the processing state of the record's own address", () => {
    const asked: string[] = []
    railStage(record, deposits(deposit()), (sipa) => void asked.push(sipa))
    expect(asked).toEqual([SIPA])
  })
})

describe("the wait", () => {
  it("has no known end under a stated reason or a stuck sweep", () => {
    const at = deposit()
    expect(railWaitOpenEnded({ deposit: at, shown: capacity })).toBe(true)
    expect(railWaitOpenEnded({ deposit: at, shown: undefined })).toBe(false)
    const stuck = deposit({ phase: "sweeping", startTime: Date.now() - STUCK_SWEEP_MS })
    expect(railWaitOpenEnded({ deposit: stuck, shown: undefined })).toBe(true)
    expect(railWaitOpenEnded({ deposit: null, shown: undefined })).toBe(false)
  })

  it("turns stuck at a sweep's deadline, once, and only for a sweep under way", () => {
    const startTime = Date.now()
    for (const phase of ["sweeping", "broadcast"] as const)
      expect(railStuckAt({ deposit: deposit({ phase, startTime }), shown: undefined })).toBe(
        startTime + STUCK_SWEEP_MS,
      )
    expect(railStuckAt({ deposit: deposit({ startTime }), shown: undefined })).toBeNull()
    const stuck = deposit({ phase: "sweeping", startTime: startTime - STUCK_SWEEP_MS })
    expect(railStuckAt({ deposit: stuck, shown: undefined })).toBeNull()
    expect(railStuckAt({ deposit: null, shown: undefined })).toBeNull()
  })
})
