import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  live: vi.fn(),
  booted: { current: "0x" + "AA".repeat(20) },
}))

vi.mock("../src/config/env", () => ({
  getConfig: () => ({ oxideProfile: { portal: h.booted.current } }),
  fetchLiveProfilePortal: h.live,
}))

const { useProfileRepoint, PROFILE_REPOINT_POLL_MS } = await import(
  "../src/features/migration/useProfileRepoint"
)

const seen: boolean[] = []
function Probe() {
  seen.push(useProfileRepoint())
  return null
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  seen.length = 0
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

async function tick() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(PROFILE_REPOINT_POLL_MS)
  })
}

describe("useProfileRepoint", () => {
  it("stays false while the live profile pins the booted portal, case aside", async () => {
    h.live.mockResolvedValue("0x" + "aa".repeat(20))
    await act(async () => root.render(<Probe />))
    await tick()
    await tick()
    expect(h.live).toHaveBeenCalledTimes(2)
    expect(seen.at(-1)).toBe(false)
  })

  it("flips to true once the live profile pins another portal", async () => {
    h.live.mockResolvedValueOnce("0x" + "aa".repeat(20)).mockResolvedValue("0x" + "bb".repeat(20))
    await act(async () => root.render(<Probe />))
    await tick()
    expect(seen.at(-1)).toBe(false)
    await tick()
    expect(seen.at(-1)).toBe(true)
  })

  it("ignores a failed poll and tries again next tick", async () => {
    h.live.mockRejectedValueOnce(new Error("cdn down")).mockResolvedValue("0x" + "bb".repeat(20))
    await act(async () => root.render(<Probe />))
    await tick()
    expect(seen.at(-1)).toBe(false)
    await tick()
    expect(seen.at(-1)).toBe(true)
  })

  it("does not poll before mount and stops after unmount", async () => {
    h.live.mockResolvedValue("0x" + "bb".repeat(20))
    await act(async () => root.render(<Probe />))
    expect(h.live).not.toHaveBeenCalled()
    act(() => root.unmount())
    root = createRoot(container)
    await tick()
    expect(h.live).not.toHaveBeenCalled()
  })
})
