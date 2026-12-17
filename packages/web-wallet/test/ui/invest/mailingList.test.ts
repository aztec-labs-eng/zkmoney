// @vitest-environment node
/** The mailing list's link: set only from an https VITE_MAILING_LIST_URL. */
import { afterEach, describe, expect, it, vi } from "vitest"

afterEach(() => vi.unstubAllEnvs())

async function urlWith(value: string | undefined): Promise<string | undefined> {
  vi.stubEnv("VITE_MAILING_LIST_URL", value)
  vi.resetModules()
  return (await import("../../../src/ui/invest/mailingList")).mailingListUrl
}

describe("mailingListUrl", () => {
  it("is unset without an https URL", async () => {
    expect(await urlWith(undefined)).toBeUndefined()
    expect(await urlWith("")).toBeUndefined()
    expect(await urlWith("http://list.example.com/join")).toBeUndefined()
    expect(await urlWith("javascript:alert(1)")).toBeUndefined()
    expect(await urlWith("not a url")).toBeUndefined()
  })

  it("is the https URL it is given", async () => {
    expect(await urlWith(" https://list.example.com/join ")).toBe("https://list.example.com/join")
  })
})
