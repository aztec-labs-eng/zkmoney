/**
 * The ticket offer read behind the visitor's "Receive to zk.money". A failed `/domain/info` is not
 * a confirmed absence: the read says so and retries on demand, so the page never starts the paid
 * signup on a network blip.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { ReadonlyStore } from "@obsidion/front-core"
import { sandboxConfig } from "../../../support/seedBootConfig"
import { pageTicketOffer } from "../../../../src/features/paylink/ticketOffer"

const fetchMock = vi.fn()
const config = await sandboxConfig()
const OFFER = { threshold: "3", schedule: { fee: "1", minDeposit: "0" } }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** Each state a reader saw, from its first `get()`, as a page renders. */
function watch<T>(store: ReadonlyStore<{ status: string; value?: T }>) {
  const seen: string[] = []
  const note = () => {
    const state = store.get()
    const shown = state.status === "ready" ? `offer:${JSON.stringify(state.value)}` : state.status
    if (seen.at(-1) !== shown) seen.push(shown)
  }
  note()
  const off = store.subscribe(note)
  note()
  return { seen, off }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe("pageTicketOffer", () => {
  it("keeps a failed read apart from an absent offer, and reads again on retry", async () => {
    fetchMock.mockResolvedValueOnce(response({ error: "account service unavailable" }, 503))
    const offers = pageTicketOffer(config)
    const { seen } = watch(offers.offer)
    await settle()
    expect(seen.at(-1)).toBe("failed")

    fetchMock.mockResolvedValueOnce(response({ goldenTicket: null }))
    offers.retry()
    await settle()
    expect(seen.at(-1)).toBe("offer:null")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("shows the prefetch to the first reader, and reads again from scratch for a later one", async () => {
    fetchMock.mockResolvedValueOnce(response({ goldenTicket: OFFER }))
    const offers = pageTicketOffer(config)
    offers.early.demand()
    await settle()
    const first = watch(offers.offer)
    expect(first.seen).toEqual([`offer:${JSON.stringify(OFFER)}`])
    first.off()
    await settle()

    fetchMock.mockResolvedValueOnce(response({ goldenTicket: { ...OFFER, threshold: "4" } }))
    const later = watch(offers.offer)
    await settle()
    expect(later.seen).toEqual(["pending", `offer:${JSON.stringify({ ...OFFER, threshold: "4" })}`])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("keeps the read for a reader that resubscribes at once, as a strict render does", async () => {
    fetchMock.mockResolvedValueOnce(response({ goldenTicket: OFFER }))
    const offers = pageTicketOffer(config)
    watch(offers.offer).off()
    const again = watch(offers.offer)
    await settle()
    expect(again.seen).toEqual(["pending", `offer:${JSON.stringify(OFFER)}`])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
