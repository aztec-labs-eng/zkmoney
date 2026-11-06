// @vitest-environment node
/** The golden ticket offer read from `/domain/info`, and the prefetch a page's first read takes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DomainInfoResponse } from "@obsidion/front-core"
import { sandboxConfig } from "../../../support/seedBootConfig"

const load = () => import("../../../../src/features/paylink/goldenTicketOffer")
/** A fresh page's offer reads over the sandbox config. */
const offers = async () =>
  (await import("../../../../src/features/paylink/ticketOffer")).pageTicketOffer(config)

const schedule = { fee: "500000", minDeposit: "0" }

/** An account service whose `/domain/info` answers `goldenTicket`. */
function serve(goldenTicket: DomainInfoResponse["goldenTicket"]) {
  const fetch = vi.fn(async (url: string) => {
    expect(new URL(url).pathname).toBe("/domain/info")
    return new Response(JSON.stringify({ goldenTicket }), {
      headers: { "Content-Type": "application/json" },
    })
  })
  vi.stubGlobal("fetch", fetch)
  return fetch
}

// Each case gets a fresh module, so a prefetch from one never serves another.
let config: Awaited<ReturnType<typeof sandboxConfig>>
beforeEach(async () => {
  vi.resetModules()
  config = await sandboxConfig()
})
afterEach(() => vi.unstubAllGlobals())

describe("the page's offer fetch", () => {
  it("returns the threshold and the schedule it buys", async () => {
    serve({ threshold: "2000000", schedule })
    const page = await offers()
    await expect(page.fetch()).resolves.toEqual({
      threshold: "2000000",
      schedule,
    })
  })

  it("offers nothing where tickets are off or the server sends no schedule", async () => {
    const page = await offers()
    serve(null)
    await expect(page.fetch()).resolves.toBeNull()
    serve({ threshold: "2000000" })
    await expect(page.fetch()).resolves.toBeNull()
  })

  it("fails on a threshold that is not base units", async () => {
    serve({ threshold: "2.5", schedule })
    const page = await offers()
    await expect(page.fetch()).rejects.toThrow()
  })
})

describe("prefetchGoldenTicketOffer", () => {
  it("reads once while a prefetch is held", async () => {
    const fetch = serve({ threshold: "2000000", schedule })
    const { prefetchGoldenTicketOffer } = await load()
    const page = await offers()
    prefetchGoldenTicketOffer(page)
    prefetchGoldenTicketOffer(page)
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
  })

  it("swallows a failed read", async () => {
    const fetch = vi.fn(async () => new Response("down", { status: 503 }))
    vi.stubGlobal("fetch", fetch)
    const unhandled = vi.fn()
    process.on("unhandledRejection", unhandled)
    try {
      const { prefetchGoldenTicketOffer } = await load()
      prefetchGoldenTicketOffer(await offers())
      await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
      await new Promise((r) => setTimeout(r, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off("unhandledRejection", unhandled)
    }
  })
})
