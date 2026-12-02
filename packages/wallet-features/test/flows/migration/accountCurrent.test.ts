import { describe, expect, it } from "vitest"
import { accountCurrent } from "../../../src/flows/migration/upgradeLock"

describe("accountCurrent", () => {
  it.each([
    ["released", undefined, true],
    ["pending", "current", true],
    ["pending", "other", false],
    ["pending", undefined, false],
    ["held", "current", false],
  ] as const)("a %s lock with a record that reads %s is current: %s", (lock, record, current) => {
    expect(accountCurrent(lock, record)).toBe(current)
  })
})
