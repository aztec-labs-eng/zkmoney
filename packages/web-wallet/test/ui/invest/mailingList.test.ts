// @vitest-environment node
/** Investments' mailing-list link, from VITE_MAILING_LIST_URL. */
import { afterEach, describe, expect, it, vi } from "vitest"

afterEach(() => vi.unstubAllEnvs())

async function linkWith(value: string | undefined): Promise<string | undefined> {
  vi.stubEnv("VITE_MAILING_LIST_URL", value)
  vi.resetModules()
  return (await import("../../../src/ui/invest/mailingList")).investMailingListLink
}

describe("investMailingListLink", () => {
  it("is unset without the setting", async () => {
    expect(await linkWith(undefined)).toBeUndefined()
  })

  it("carries the Investments placement", async () => {
    expect(await linkWith("https://list.example.com/join")).toBe(
      "https://list.example.com/join?utm_source=wallet&utm_medium=app&utm_campaign=investments",
    )
  })
})
