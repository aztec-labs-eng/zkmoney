// @vitest-environment node
/** A pre-boot navigation waits for the wallet's router, which applies it before it reads the URL. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  __resetPreBootTapsForTests,
  applyPreBootNavigation,
  preBootNavigator,
} from "../../src/ui/preBootTaps"

/** The tab's history entries, newest last. */
let entries: string[]
beforeEach(() => {
  __resetPreBootTapsForTests()
  entries = ["/"]
  vi.stubGlobal("history", {
    pushState: (_: unknown, __: string, url: string) => void entries.push(url),
    replaceState: (_: unknown, __: string, url: string) => void (entries[entries.length - 1] = url),
  })
  vi.stubGlobal("location", { pathname: "/" })
})
afterEach(() => vi.unstubAllGlobals())

describe("preBootNavigator before the wallet's router is up", () => {
  it("applies the last push once, as a new history entry", () => {
    preBootNavigator.push("/claim")
    preBootNavigator.push({ pathname: "/enter", search: "?next=%2Fpay" })
    applyPreBootNavigation()
    applyPreBootNavigation()
    expect(entries).toEqual(["/", "/enter?next=%2Fpay"])
  })

  it("applies a replace in place", () => {
    preBootNavigator.replace("/enter")
    applyPreBootNavigation()
    expect(entries).toEqual(["/enter"])
  })

  it("applies nothing when nothing navigated", () => {
    applyPreBootNavigation()
    expect(entries).toEqual(["/"])
  })
})
