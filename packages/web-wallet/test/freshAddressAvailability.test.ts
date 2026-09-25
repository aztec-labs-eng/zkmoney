import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: Network.TESTNET }) }))
vi.mock("../src/config/oxideTuple", () => ({ getOxideTuple: vi.fn() }))

/** Renders the hook's value as text so the test reads it back from the DOM. */
async function probe(useHook: () => boolean | undefined): Promise<string> {
  const host = document.createElement("div")
  const root = createRoot(host)
  const Probe = () => createElement("span", null, String(useHook()))
  await act(async () => {
    root.render(createElement(Probe))
  })
  const text = host.textContent ?? ""
  await act(async () => {
    root.unmount()
  })
  return text
}

describe("useFreshAddressAvailable", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it("is closed on a network without a swap stack", async () => {
    const { useFreshAddressAvailable } = await import(
      "../src/features/withdraw/freshAddressAvailability"
    )
    expect(await probe(useFreshAddressAvailable)).toBe("false")
  })

  it("opens under the showcase flag without reading the manifest", async () => {
    vi.stubEnv("VITE_FRESH_ADDRESS_SHOWCASE", "true")
    const { useFreshAddressAvailable } = await import(
      "../src/features/withdraw/freshAddressAvailability"
    )
    const { getOxideTuple } = await import("../src/config/oxideTuple")
    expect(await probe(useFreshAddressAvailable)).toBe("true")
    expect(getOxideTuple).not.toHaveBeenCalled()
  })
})
