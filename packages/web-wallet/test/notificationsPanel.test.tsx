/**
 * The bell panel reads the shared notification store: the "N new" badge counts unread entries, a
 * row tap dismisses its entry and hands the activity feed the router state that opens its detail,
 * and a live row spins instead of showing a timestamp and survives the tap.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AppNotificationStore,
  type AppNotificationEntry,
  type IStorageAdapter,
} from "@obsidion/front-core"
import {
  claimOperation,
  markSending,
  nextOperationId,
  retireOperation,
  startOperation,
  type OperationHandle,
} from "@obsidion/sdk"
import { NotificationsPanel, freshToasts, toastKey } from "../src/ui/NotificationsPanel"

const layout = vi.hoisted(() => ({ phone: false }))
vi.mock("../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => layout.phone }))

const cancels = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock("../src/features/operationCancel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/operationCancel")>()),
  requestOperationCancel: cancels.request,
}))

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
    layout.phone = false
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

  it("spins on a live row and leaves it for its producer to retire", async () => {
    const store = AppNotificationStore.get()
    await store.upsert({
      id: "send:1",
      producer: "send",
      domain: "transaction",
      sourceId: "send:1",
      title: "Sending",
      description: "$25 to @alice · Proving privately",
      timestampMs: 1_700_000_000_000,
      systemIcon: "arrow.up.right",
      severity: "info",
      pending: true,
      target: { type: "transfer.pending" },
    })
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
    const row = Array.from(
      container.querySelectorAll<HTMLButtonElement>(".ww-notifications__row"),
    ).find((r) => r.textContent?.includes("Proving privately"))!
    expect(row.querySelector(".zkm-spinner-icon")).toBeTruthy()

    await act(async () => row.click())
    expect(store.get("send:1")?.dismissedAt).toBeUndefined()
  })

  it("uses a dismissible native sheet on phones and the existing panel on desktop", async () => {
    layout.phone = true
    const close = vi.fn()
    await act(async () =>
      root.render(
        <MemoryRouter>
          <NotificationsPanel onClose={close} />
        </MemoryRouter>,
      ),
    )
    const dialog = container.querySelector("dialog")!
    expect(dialog.open).toBe(true)
    expect(dialog.getAttribute("aria-label")).toBe("Notifications")
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Close notifications"]')!.click(),
    )
    expect(close).toHaveBeenCalledOnce()
    close.mockClear()
    await act(async () =>
      dialog.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(close).toHaveBeenCalledOnce()
    layout.phone = false
    await act(async () =>
      root.render(
        <MemoryRouter>
          <NotificationsPanel onClose={close} />
        </MemoryRouter>,
      ),
    )
    expect(container.querySelector("dialog")).toBeNull()
    expect(container.querySelector('.ww-notifications[role="dialog"]')).not.toBeNull()
  })

  describe("a live row's stop control", () => {
    let live: OperationHandle | undefined

    afterEach(async () => {
      await act(async () => live?.end())
      live = undefined
      cancels.request.mockReset()
    })

    async function seedLiveRow(
      id: string,
      target: AppNotificationEntry["target"],
      producer: string,
      description: string,
    ) {
      await AppNotificationStore.get().upsert({
        id,
        producer,
        domain: "transaction",
        sourceId: id,
        title: "In flight",
        description,
        timestampMs: 1_700_000_000_000,
        systemIcon: "arrow.up.right",
        severity: "info",
        pending: true,
        target,
      })
    }

    async function renderPanel() {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <NotificationsPanel onClose={() => {}} />
          </MemoryRouter>,
        ),
      )
    }

    /** Rows are found by a summary unique to each test, which survives the stage text changing. */
    function itemFor(summary: string): HTMLElement {
      return Array.from(container.querySelectorAll<HTMLElement>(".ww-notifications__item")).find(
        (item) => item.textContent?.includes(summary) ?? false,
      )!
    }

    it("offers a visible stop button while the row's operation runs, and asks before cancelling", async () => {
      const operationId = nextOperationId("send")
      live = startOperation("send", operationId)
      await seedLiveRow(
        "send:stop-1",
        { type: "transfer.pending", operationId },
        "send",
        "$11 to @dora · Proving privately",
      )
      await renderPanel()

      const item = itemFor("$11 to @dora")
      const stop = item.querySelector<HTMLButtonElement>('[aria-label="Cancel send"]')!
      expect(stop).toBeTruthy()
      expect(item.querySelector(".ww-notifications__time")).toBeNull()

      await act(async () => stop.click())
      expect(cancels.request).toHaveBeenCalledWith(
        expect.objectContaining({ operationId, noun: "send" }),
      )
      expect(live.context.abortController.signal.aborted).toBe(false)
    })

    it("offers the stop before the flow's operation opens, while the cancel would be remembered", async () => {
      const operationId = nextOperationId("paylink-claim")
      claimOperation(operationId)
      try {
        await seedLiveRow(
          "paylink-claim:stop-4",
          { type: "transfer.pending", operationId },
          "paylink-claim",
          "$6 via paylink · Signing in",
        )
        await renderPanel()

        const item = itemFor("$6 via paylink")
        const stop = item.querySelector<HTMLButtonElement>('[aria-label="Cancel claim"]')!
        expect(stop).toBeTruthy()

        await act(async () => stop.click())
        expect(cancels.request).toHaveBeenCalledWith(
          expect.objectContaining({ operationId, noun: "claim" }),
        )
      } finally {
        retireOperation(operationId)
      }
    })

    it("shows only the plain spinner when the row's operation is not live", async () => {
      await seedLiveRow(
        "send:stale-1",
        {
          type: "transfer.pending",
          operationId: nextOperationId("send"),
        } as AppNotificationEntry["target"],
        "send",
        "$3 to @carol · Proving privately",
      )
      await renderPanel()

      const item = itemFor("$3 to @carol")
      expect(item.querySelector('[aria-label="Cancel send"]')).toBeNull()
      expect(item.querySelector(".ww-notifications__time .zkm-spinner-icon")).toBeTruthy()
    })

    it("reads Cancelling and offers no stop once a cancel is accepted", async () => {
      const operationId = nextOperationId("paylink-create")
      live = startOperation("paylink-create", operationId)
      live.context.abortController.abort()
      await seedLiveRow(
        "paylink-create:stop-2",
        { type: "transfer.pending", operationId },
        "paylink-create",
        "$9 paylink · Proving privately",
      )
      await renderPanel()

      const item = itemFor("$9 paylink")
      expect(item.textContent).toContain("$9 paylink · Cancelling…")
      expect(item.querySelector('[aria-label="Cancel paylink"]')).toBeNull()
      expect(item.querySelector(".ww-stop-spinner")).toBeTruthy()
    })

    it("shows the plain spinner once the tx is being sent", async () => {
      const operationId = nextOperationId("paylink-claim")
      live = startOperation("paylink-claim", operationId)
      markSending(live.context)
      await seedLiveRow(
        "paylink-claim:stop-3",
        { type: "transfer.pending", operationId },
        "paylink-claim",
        "$4 via paylink · Submitting",
      )
      await renderPanel()

      const item = itemFor("$4 via paylink")
      expect(item.querySelector('[aria-label="Cancel claim"]')).toBeNull()
      expect(item.querySelector(".ww-notifications__time .zkm-spinner-icon")).toBeTruthy()
    })

    it("reads a withdrawal's operation id from its bridge target", async () => {
      const operationId = nextOperationId("withdraw")
      live = startOperation("withdraw", operationId)
      await seedLiveRow(
        "bridge:withdrawal:w-1:inflight",
        { type: "bridge.txDetail", bridgeKind: "withdrawal", sourceId: "w-1", operationId },
        "bridge",
        "4 DAI · Proving privately",
      )
      await renderPanel()

      await act(async () =>
        itemFor("4 DAI")
          .querySelector<HTMLButtonElement>('[aria-label="Cancel withdrawal"]')!
          .click(),
      )
      expect(cancels.request).toHaveBeenCalledWith(
        expect.objectContaining({ operationId, noun: "withdrawal" }),
      )
    })
  })
})

describe("freshToasts", () => {
  const entry = (patch: Partial<AppNotificationEntry>): AppNotificationEntry =>
    ({
      id: "send:1",
      producer: "send",
      domain: "transaction",
      sourceId: "send:1",
      title: "Sending",
      description: "$25 to @alice",
      timestampMs: 1,
      systemIcon: "arrow.up.right",
      severity: "info",
      read: false,
      ...patch,
    } as AppNotificationEntry)

  it("never toasts a live row — the flow pops the panel itself once the user has signed", () => {
    expect(freshToasts([entry({ pending: true })], new Set())).toEqual([])
  })

  it("toasts the outcome of a row it watched in flight", () => {
    const seen = new Set([toastKey(entry({ pending: true }))])
    expect(freshToasts([entry({})], seen)).toHaveLength(1)
  })

  it("toasts a settled entry once, and never one already read", () => {
    const seen = new Set([toastKey(entry({}))])
    expect(freshToasts([entry({})], seen)).toEqual([])
    expect(freshToasts([entry({ read: true })], new Set())).toEqual([])
  })
})
