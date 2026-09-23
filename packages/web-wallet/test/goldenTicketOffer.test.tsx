/**
 * The ticket offer read behind the visitor's "Receive to zk.money". A failed `/domain/info` is not
 * a confirmed absence: the hook says so and retries on demand, so the page never starts the paid
 * signup on a network blip.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ domainInfo: vi.fn() }))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  AccountServiceClient: class {
    domainInfo = h.domainInfo
  },
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ accountServiceUrl: "http://account.test" }),
}))

const { useGoldenTicketOffer } = await import("../src/features/paylink/goldenTicketOffer")

const OFFER = { threshold: "3", schedule: { fee: "1", minDeposit: "0" } }
let retry: () => void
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
  h.domainInfo.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("useGoldenTicketOffer", () => {
  it("reads the offer, and a server without tickets or without the schedule as none", async () => {
    h.domainInfo.mockResolvedValueOnce({ goldenTicket: OFFER })
    await mount()
    expect(state()).toBe("offer:3")
    expect(h.domainInfo).toHaveBeenCalledOnce()
  })

  it.each([
    ["no tickets", { goldenTicket: null }],
    ["a schedule-less server", { goldenTicket: { threshold: "3" } }],
  ])("reads %s as a confirmed absence", async (_label, info) => {
    h.domainInfo.mockResolvedValueOnce(info)
    await mount()
    expect(state()).toBe("none")
  })

  it("keeps a failed read apart from an absent offer, and reads again on retry", async () => {
    h.domainInfo.mockRejectedValueOnce(new Error("account service unreachable"))
    await mount()
    expect(state()).toBe("failed")

    h.domainInfo.mockResolvedValueOnce({ goldenTicket: OFFER })
    await act(async () => retry())
    expect(state()).toBe("offer:3")
    expect(h.domainInfo).toHaveBeenCalledTimes(2)
  })

  it("shows the read in flight again while a retry runs", async () => {
    h.domainInfo.mockRejectedValueOnce(new Error("unreachable"))
    await mount()
    expect(state()).toBe("failed")
    let settle!: (v: unknown) => void
    h.domainInfo.mockReturnValueOnce(new Promise((r) => (settle = r)))
    act(() => retry())
    expect(state()).toBe("loading")
    await act(async () => settle({ goldenTicket: null }))
    expect(state()).toBe("none")
  })
})
