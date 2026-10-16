import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { foundry } from "viem/chains"
import { useEnsAddress, type EnsLookup } from "../src/lib/ens"

// A local chain has no ENS registry, so every lookup settles as "missing" without a network call.
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: foundry.id, l1RpcUrl: "http://127.0.0.1:1" }),
}))

let root: Root
let container: HTMLDivElement
const seen: EnsLookup[] = []

function Probe({ text }: { text: string }) {
  seen.push(useEnsAddress(text))
  return null
}

const show = (text: string) => act(() => root.render(<Probe text={text} />))

beforeEach(() => {
  vi.useFakeTimers()
  container = document.createElement("div")
  root = createRoot(container)
  seen.length = 0
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe("useEnsAddress", () => {
  it("looks a re-entered name up afresh instead of reusing the last answer", async () => {
    await show("alice.eth")
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(seen.at(-1)).toEqual({ name: "alice.eth", state: "missing" })

    await show("")
    seen.length = 0
    await show("alice.eth")
    expect(seen[0]).toEqual({ name: "alice.eth", state: "resolving" })
  })
})
