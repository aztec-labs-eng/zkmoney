import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const fireEvent = vi.fn()
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/analytics")>()),
  fireEvent: (...args: unknown[]) => fireEvent(...args),
}))

import { useProvingOutcome } from "../src/ui/hooks"

function Probe({ active, stage }: { active: boolean; stage?: string }) {
  useProvingOutcome(active, "send", stage)
  return null
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  fireEvent.mockClear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const render = (el: React.ReactElement) => act(() => root.render(el))

describe("useProvingOutcome", () => {
  it("fires proving_cancelled with the live stage when unmounted mid-flight", () => {
    render(<Probe active stage="proving" />)
    act(() => root.unmount())
    expect(fireEvent).toHaveBeenCalledTimes(1)
    expect(fireEvent).toHaveBeenCalledWith("proving_cancelled", {
      flow: "send",
      stage: "proving",
    })
  })

  it("stays silent when the flow completed before unmount", () => {
    render(<Probe active stage="proving" />)
    render(<Probe active={false} />)
    act(() => root.unmount())
    expect(fireEvent).not.toHaveBeenCalled()
  })

  it("fires proving_abandoned on pagehide only while active", () => {
    render(<Probe active stage="submitting" />)
    act(() => {
      window.dispatchEvent(new Event("pagehide"))
    })
    expect(fireEvent).toHaveBeenCalledTimes(1)
    expect(fireEvent).toHaveBeenCalledWith("proving_abandoned", {
      flow: "send",
      stage: "submitting",
    })

    fireEvent.mockClear()
    render(<Probe active={false} />)
    act(() => {
      window.dispatchEvent(new Event("pagehide"))
    })
    expect(fireEvent).not.toHaveBeenCalled()
  })

  it("reports the current stage, not the one captured at activation", () => {
    render(<Probe active stage="building" />)
    render(<Probe active stage="proving" />)
    act(() => {
      window.dispatchEvent(new Event("pagehide"))
    })
    expect(fireEvent).toHaveBeenCalledTimes(1)
    expect(fireEvent).toHaveBeenCalledWith("proving_abandoned", {
      flow: "send",
      stage: "proving",
    })
  })
})
