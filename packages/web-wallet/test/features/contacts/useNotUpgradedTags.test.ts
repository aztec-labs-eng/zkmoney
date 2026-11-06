// @vitest-environment node
/** The not-upgraded check shares a registry read still running, and reads again once it settles. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { resolve } from "../../../src/features/contacts/useNotUpgradedTags"
import { testPage } from "../../support/page"
import { seedBootConfig } from "../../support/seedBootConfig"

beforeAll(seedBootConfig)
afterEach(() => vi.unstubAllGlobals())

describe("resolve", () => {
  it("shares a running read, gives undefined when it fails, and reads again after", async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError("network down")
    })
    vi.stubGlobal("fetch", fetch)
    const page = testPage()
    const first = resolve(page, "mina")
    expect(resolve(page, "mina")).toBe(first)
    expect(resolve(page, "ada")).not.toBe(first)
    await expect(first).resolves.toBeUndefined()
    const again = resolve(page, "mina")
    expect(again).not.toBe(first)
    await expect(again).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalled()
  })
})
