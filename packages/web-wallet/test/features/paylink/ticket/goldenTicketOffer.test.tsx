// Guards: a failed offer read is not an absent offer; a stale prefetch never wins.
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const fetchMock = vi.fn()
const config = await (await import("../../../support/seedBootConfig")).sandboxConfig()

const { prefetchGoldenTicketOffer, useGoldenTicketOffer } = await import(
  "../../../../src/features/paylink/goldenTicketOffer"
)
const { openTestSession } = await import("../../../support/session")
const { closeSession } = await import("../../../../src/session/session")

const OFFER = { threshold: "3", schedule: { fee: "1", minDeposit: "0" } }
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
let retry: () => void
let offers: ReturnType<typeof openTestSession>["page"]["ticketOffer"]
function Probe() {
  const read = useGoldenTicketOffer()
  retry = read.retry
  return (
    <span data-testid="read">
      {read.failed
        ? "failed"
        : read.offer === undefined
        ? "loading"
        : read.offer === null
        ? "none"
        : `offer:${read.offer.threshold}`}
    </span>
  )
}

let container: HTMLDivElement
let root: Root
const state = () => container.querySelector('[data-testid="read"]')?.textContent
const mount = () => act(async () => root.render(<Probe />))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  offers = openTestSession({ config }).page.ticketOffer
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  closeSession()
  vi.unstubAllGlobals()
})

describe("useGoldenTicketOffer", () => {
  it.each(["", "0x3"])(
    "reads a threshold that is not base units (%j) as a failed read, not an offer",
    async (threshold) => {
      fetchMock.mockResolvedValueOnce(response({ goldenTicket: { ...OFFER, threshold } }))
      await mount()
      expect(state()).toBe("failed")
    },
  )

  it("keeps a failed read apart from an absent offer, and reads again on retry", async () => {
    fetchMock.mockResolvedValueOnce(response({ error: "account service unavailable" }, 503))
    await mount()
    expect(state()).toBe("failed")

    fetchMock.mockResolvedValueOnce(response({ goldenTicket: OFFER }))
    await act(async () => retry())
    expect(state()).toBe("offer:3")
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("starts a later read on the page from scratch, never from the early read another took", async () => {
    fetchMock.mockResolvedValueOnce(response({ goldenTicket: OFFER }))
    await act(async () => prefetchGoldenTicketOffer(offers))
    await mount()
    act(() => root.unmount())
    root = createRoot(container)

    const seen: string[] = []
    function Later() {
      const { offer } = useGoldenTicketOffer()
      const shown = offer ? `offer:${offer.threshold}` : "loading"
      if (seen.at(-1) !== shown) seen.push(shown)
      return null
    }
    fetchMock.mockResolvedValueOnce(response({ goldenTicket: { ...OFFER, threshold: "4" } }))
    await act(async () => root.render(<Later />))
    expect(seen).toEqual(["loading", "offer:4"])
  })
})
