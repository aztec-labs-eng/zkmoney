/**
 * The web wallet's golden ticket prover starts bb.js with the iPhone settings on a desktop-mode
 * iPad, and with none of them on a Mac.
 */
import { Barretenberg } from "@aztec-foundation/bb.js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { browserProvers } from "../../src/platform/browserPlatform"
import { IPHONE_BB_SETTINGS, offMacUserAgent, onMacUserAgent } from "../support/macUserAgent"

afterEach(() => {
  offMacUserAgent()
  vi.restoreAllMocks()
})

describe("browserProvers' golden ticket prover", () => {
  it.each([
    ["a desktop-mode iPad, with the iPhone settings", 5, IPHONE_BB_SETTINGS],
    ["a Mac, with none of them", 0, {}],
  ])("starts bb.js for its warm-up on %s", async (_device, touchPoints, settings) => {
    onMacUserAgent(touchPoints)
    const start = vi.spyOn(Barretenberg, "initSingleton").mockResolvedValue({} as Barretenberg)
    const page = () => ({ now: () => 0 })
    await browserProvers(async () => {}, {} as never, page).goldenTicket.warm()
    expect(start).toHaveBeenCalledOnce()
    const [options] = start.mock.calls[0]!
    expect({ memory: options?.memory, srsSize: options?.srsSize }).toEqual(settings)
  })
})
