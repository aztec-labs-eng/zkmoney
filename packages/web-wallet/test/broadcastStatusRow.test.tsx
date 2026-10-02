/** The status line under an address whose broadcast has not landed, read off the real ledger. */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { OperationStore } from "@obsidion/front-core"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"
import {
  WAITING_FOR_REGISTRATION,
  WAITING_FOR_UNLOCK,
  getBroadcastLedger,
  resetBroadcastsForTests,
} from "../src/features/broadcasts/broadcasts"
import { BroadcastStatusRow } from "../src/features/broadcasts/BroadcastStatusRow"
import { getOperationStore } from "../src/features/operations/operations"

const ADDRESS = "0x00000000000000000000000000000000000000c3"
let root: Root
let container: HTMLDivElement
const row = () => container.querySelector<HTMLElement>('[data-testid="broadcast-status"]')
const render = () => act(async () => root.render(<BroadcastStatusRow address={ADDRESS} />))

beforeEach(async () => {
  localStorage.clear()
  resetBroadcastsForTests()
  OperationStore.reset()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
  await getBroadcastLedger().enqueue({
    address: ADDRESS,
    kind: "deposit",
    scope: null,
    source: { type: "slot", cacheKey: "k", day: 1, nonce: 0 },
  })
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
})

describe("BroadcastStatusRow", () => {
  it("names the proving stage and how long it has run, then disappears once it lands", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] })
    const ledger = getBroadcastLedger()
    await getOperationStore().begin({
      operationId: "op",
      flow: "deposit",
      summary: "Deposit address",
      scope: null,
      resumable: true,
    })
    await ledger.setOperation(ADDRESS, "op")
    await ledger.markProving(ADDRESS)
    provingProgress.emitStageStart(ProvingStage.Proving, "op")
    await render()
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)))
    expect(row()?.textContent).toMatch(/^Proving privately… [34]s$/)

    await act(async () => void (await ledger.markLanded(ADDRESS)))
    expect(row()).toBeNull()
  })

  it.each([
    [WAITING_FOR_UNLOCK, "Unlock your wallet to publish this address"],
    [WAITING_FOR_REGISTRATION, "Publishes once your tag is registered"],
  ])("says what a deferred broadcast waits for (%s)", async (reason, line) => {
    await getBroadcastLedger().defer(ADDRESS, Date.now() + 30_000, reason)
    await render()
    expect(row()?.textContent).toBe(line)
  })

  it("reads as pending before the ledger holds the address", async () => {
    await act(async () =>
      root.render(<BroadcastStatusRow address="0x00000000000000000000000000000000000000c4" />),
    )
    expect(row()?.textContent).toBe("Publishing your address shortly")
  })

  it("counts down a retry, and offers one once the ledger stops retrying on its own", async () => {
    const ledger = getBroadcastLedger()
    await ledger.markFailed(ADDRESS, "offline")
    await render()
    expect(row()?.textContent).toMatch(/^Couldn't publish yet\. Trying again in \d+s$/)
    expect(row()?.querySelector("button")).toBeNull()

    await act(async () => {
      await ledger.markFailed(ADDRESS, "offline")
      await ledger.markFailed(ADDRESS, "offline")
    })
    expect(row()?.textContent).toContain("Couldn't publish this address")
    await act(async () => row()!.querySelector("button")!.click())
    expect(ledger.get(ADDRESS)).toMatchObject({ state: "queued", failures: 0 })
    expect(row()?.dataset.status).toBe("waiting")
  })
})
