// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { REGISTRATION_ASK_DEPOSIT_TOTAL } from "@obsidion/core/constants"
import { reportShortAsk } from "../../src/config/registrationAsks"

/** The asks of a build made with `env`. */
async function asksBuiltWith(env: Record<string, string>) {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
  vi.resetModules()
  return (await import("../../src/config/registrationAsks")).registrationAsks
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("the registration asks", () => {
  it.each([
    ["the core figures without an override", {}, REGISTRATION_ASK_DEPOSIT_TOTAL],
    [
      "each kind's override, in base units",
      {
        VITE_REGISTRATION_ASK_DEPOSIT_TOTAL: "7000",
        VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL: "3000",
      },
      { standard: 7000n, earned_tag: 3000n },
    ],
    [
      "the core figure for an override that is empty or not a whole number",
      {
        VITE_REGISTRATION_ASK_DEPOSIT_TOTAL: "5.5",
        VITE_REGISTRATION_EARNED_ASK_DEPOSIT_TOTAL: "",
      },
      REGISTRATION_ASK_DEPOSIT_TOTAL,
    ],
  ])("are %s", async (_, env, asks) => {
    expect(await asksBuiltWith(env)).toEqual(asks)
  })

  it("report a schedule whose floor outgrew the standard ask as it is read", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      reportShortAsk({ min: REGISTRATION_ASK_DEPOSIT_TOTAL.standard, fee: 1n })
      expect(report).toHaveBeenCalledTimes(1)
    } finally {
      report.mockRestore()
    }
  })
})
