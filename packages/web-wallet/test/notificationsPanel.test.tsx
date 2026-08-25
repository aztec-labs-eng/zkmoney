/**
 * The bell panel reads the shared notification store: the "N new" badge counts unread entries, and
 * a row tap dismisses its entry and hands the activity feed the router state that opens its detail.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { AppNotificationStore, type IStorageAdapter } from "@obsidion/front-core"
import { NotificationsPanel } from "../src/ui/NotificationsPanel"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const memory = new Map<string, string>()
const adapter: IStorageAdapter = {
  getItem: async (k) => memory.get(k) ?? null,
  setItem: async (k, v) => void memory.set(k, v),
  removeItem: async (k) => void memory.delete(k),
  clear: async () => memory.clear(),
}

let landed: unknown = null
function Activity() {
  landed = useLocation().state
  return <p>activity</p>
}

describe("NotificationsPanel", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    const store = AppNotificationStore.get(adapter)
    await store.load()
    await store.createIfAbsent({
      id: "transfer:receive:0xabc",
      producer: "transfer",
      domain: "transfer",
      sourceId: "0xabc",
      title: "Transfer received",
      description: "+1 ETH from @alice",
      timestampMs: 1_700_000_000_000,
      systemIcon: "arrow.down.left",
      severity: "success",
      target: { type: "transfer.txDetail", txHash: "0xabc" },
    })
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("counts unread, then marks read and routes the tap to the activity feed", async () => {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<NotificationsPanel onClose={() => {}} />} />
            <Route path="/activity" element={<Activity />} />
          </Routes>
        </MemoryRouter>,
      )
    })
    expect(container.textContent).toContain("1 new")
    expect(container.textContent).toContain("+1 ETH from @alice")

    await act(async () => {
      container.querySelector<HTMLButtonElement>(".ww-notifications__row")!.click()
    })
    expect(landed).toEqual({
      openTxHash: "0xabc",
      notice: "Transfer received — +1 ETH from @alice",
    })
    expect(AppNotificationStore.get().unreadCount()).toBe(0)
    expect(AppNotificationStore.get().get("transfer:receive:0xabc")?.dismissedAt).toBeTruthy()
  })
})
