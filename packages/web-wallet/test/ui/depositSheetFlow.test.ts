// @vitest-environment node
/** Home's deposit sheet request goes with Home's route, and stays through a restart on it. */
import { describe, expect, it } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import { depositSheetFlow } from "../../src/ui/onboarding/ActivationHome/depositSheetFlow"

describe("depositSheetFlow", () => {
  it("drops the request when Home leaves for another route", () => {
    const asked = memoryStore(true)
    let path = "/"
    const home = new AbortController()
    depositSheetFlow(asked, () => path).start(home.signal)
    path = "/activity"
    home.abort()
    expect(asked.get()).toBe(false)
  })

  it("keeps the request the signup made when StrictMode aborts the first start on Home", () => {
    const asked = memoryStore(true)
    const flow = depositSheetFlow(asked, () => "/")
    const first = new AbortController()
    flow.start(first.signal)
    first.abort()
    flow.start(new AbortController().signal)
    expect(asked.get()).toBe(true)
  })
})
