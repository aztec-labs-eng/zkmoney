// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  accountGroup,
  DEPOSIT_SCAN,
  depositGroup,
  groupsIsolated,
  SHARED,
  withdrawalGroup,
} from "../../src/config/isolation"

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("isolation groups", () => {
  it("names one group per deposit address, whatever its case", () => {
    expect(depositGroup("0xAbC0000000000000000000000000000000000001")).toBe(
      "deposit:0xabc0000000000000000000000000000000000001",
    )
    expect(depositGroup("0xA")).toBe(depositGroup("0xa"))
    expect(depositGroup("0xa")).not.toBe(depositGroup("0xb"))
  })

  it("names one group per withdrawal record", () => {
    expect(withdrawalGroup("wdraw_1")).toBe("withdrawal:wdraw_1")
    expect(withdrawalGroup("wdraw_1")).not.toBe(withdrawalGroup("wdraw_2"))
  })

  it("keeps the account, the deposit scan and shared data apart", () => {
    expect(new Set([accountGroup(), DEPOSIT_SCAN, SHARED]).size).toBe(3)
  })

  it("isolates in the Desktop build alone", () => {
    vi.stubEnv("VITE_DESKTOP_BUILD", "true")
    expect(groupsIsolated()).toBe(true)
    vi.stubEnv("VITE_DESKTOP_BUILD", "")
    expect(groupsIsolated()).toBe(false)
  })
})
