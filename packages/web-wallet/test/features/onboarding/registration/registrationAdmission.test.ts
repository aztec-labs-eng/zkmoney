import type { SipaDeposit } from "@obsidion/front-core"
import { beforeEach, describe, expect, it } from "vitest"
import {
  admissionFloor,
  depositAdmitted,
  refundedEntry,
} from "../../../../src/features/registration/admission"
import { rememberRegistrationRoute } from "../../../../src/features/registration/registrationFunnel"
import { pendingRecord, SIPA } from "../../../support/registrationFixtures"

const record = pendingRecord()
const deposit = (over: Partial<SipaDeposit>) => ({ sipaAddress: SIPA, ...over } as SipaDeposit)
const sweeps = (grossAmount: bigint) => [{ grossAmount: grossAmount.toString() }] as never

describe("a registration's deposit admits", () => {
  // A drawn tag: the registration is at the earned price.
  beforeEach(() => rememberRegistrationRoute(record.tag, "random"))

  it.each([
    ["no deposit record", () => undefined, false],
    [
      "a balance short of the floor",
      (f: bigint) => deposit({ heldBalance: String(f - 1n) }),
      false,
    ],
    ["a balance at the floor", (f: bigint) => deposit({ heldBalance: String(f) }), true],
    // The sweep emptied the address before the registry read: what it took still admits.
    [
      "a claimed sweep that took the floor",
      (f: bigint) => deposit({ heldBalance: "0", sweeps: sweeps(f) }),
      true,
    ],
    ["a sweep not yet claimed", (f: bigint) => deposit({ pendingSweeps: sweeps(f) }), true],
    ["a sweep short of the floor", (f: bigint) => deposit({ sweeps: sweeps(f - 1n) }), false],
  ])("%s: %s", (_, held, admitted) => {
    expect(depositAdmitted(record, held(admissionFloor(record)))).toBe(admitted)
  })

  it("not at all on a bought tag, whose quote expects no earned price", () => {
    rememberRegistrationRoute(record.tag, "paid")
    const held = deposit({ heldBalance: String(admissionFloor(record)) })
    expect(depositAdmitted(record, held)).toBe(false)
  })

  it("carries a refund's entry onto the record only when the refund met the floor", () => {
    const floor = admissionFloor(record)
    const txHash = `0x${"ab".repeat(32)}` as const
    expect(refundedEntry(record, { amount: floor - 1n, txHash })).toBeUndefined()
    expect(refundedEntry(record, { amount: floor, txHash })).toEqual({
      sipaAddress: SIPA,
      recoveryTxHash: txHash,
      amount: floor.toString(),
    })
  })
})
