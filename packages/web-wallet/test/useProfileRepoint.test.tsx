import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  live: vi.fn(),
  booted: { current: "0x" + "AA".repeat(20) },
}))

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ oxideProfile: { portal: h.booted.current } }),
  fetchLiveProfilePortal: h.live,
}))

const { useProfileRepoint } = await import("../src/features/migration/useProfileRepoint")

const POLL_MS = 20
const seen: boolean[] = []
function Probe() {
  seen.push(useProfileRepoint(POLL_MS))
  return null
}

let container: HTMLDivElement
let root: Root
let client: QueryClient

beforeEach(() => {
  vi.clearAllMocks()
  seen.length = 0
  client = new QueryClient()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  client.clear()
  container.remove()
})

async function render() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    )
  })
}

const polls = (n: number) =>
  vi.waitFor(() => expect(h.live.mock.calls.length).toBeGreaterThanOrEqual(n))

describe("useProfileRepoint", () => {
  it("does not poll at mount and stays false while the live portal matches, case aside", async () => {
    h.live.mockResolvedValue("0x" + "aa".repeat(20))
    await render()
    expect(h.live).not.toHaveBeenCalled()
    await polls(2)
    await act(async () => {})
    expect(seen.at(-1)).toBe(false)
  })

  it("flips to true on the first successful poll that pins another portal", async () => {
    h.live.mockResolvedValueOnce("0x" + "aa".repeat(20)).mockResolvedValue("0x" + "bb".repeat(20))
    await render()
    await vi.waitFor(() => expect(seen.at(-1)).toBe(true))
    expect(h.live.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it("survives a failed poll and prompts on the next successful one", async () => {
    h.live.mockRejectedValueOnce(new Error("cdn down")).mockResolvedValue("0x" + "bb".repeat(20))
    await render()
    await vi.waitFor(() => expect(seen.at(-1)).toBe(true))
  })

  it("stops polling after unmount", async () => {
    h.live.mockResolvedValue("0x" + "aa".repeat(20))
    await render()
    await polls(1)
    act(() => root.unmount())
    root = createRoot(container)
    const count = h.live.mock.calls.length
    await new Promise((resolve) => setTimeout(resolve, POLL_MS * 4))
    expect(h.live.mock.calls.length).toBe(count)
  })
})
