/**
 * Browser notifications: an event entering the bell shows a system notification only while the page
 * is hidden or out of focus, permission is granted and this device turned it on. Live rows
 * and status rows stay in the bell, and no entry shows twice. A click lands where the bell's own tap
 * does. Phones show it through the wallet's worker. The bell's card asks only from a tap.
 */
import { readFileSync } from "node:fs"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  AppNotificationStore,
  contactAddedNotificationInput,
  reorgNotificationInput,
  type AppNotificationEntry,
  type CreateAppNotificationInput,
  type IStorageAdapter,
  type OperationRecord,
} from "@obsidion/front-core"
import {
  BROWSER_NOTIFICATIONS_KEY,
  BrowserNotificationsCard,
} from "../src/features/notifications/browserNotifications"
import {
  BrowserNotificationsMount,
  notifiesSystem,
} from "../src/features/notifications/BrowserNotificationsMount"
import { useMigrationDialogRequest } from "../src/features/migration/migrationDialog"
import { operationEntry } from "../src/features/operations/operationEntries"

class FakeNotification {
  static permission: NotificationPermission = "granted"
  static requestPermission = vi.fn(async () => FakeNotification.permission)
  static shown: FakeNotification[] = []
  onclick: (() => void) | null = null
  close = vi.fn()
  constructor(public title: string, public options: NotificationOptions) {
    FakeNotification.shown.push(this)
  }
}

const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/129.0 Mobile Safari/537.36"

/** A navigator.serviceWorker whose register resolves to an active registration. */
function fakeWorkers() {
  const container = Object.assign(new EventTarget(), {
    showNotification: vi.fn(async (_title: string, _options: NotificationOptions) => {}),
    register: vi.fn(),
    startMessages: vi.fn(),
  })
  container.register.mockResolvedValue({ active: {}, showNotification: container.showNotification })
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: container })
  return container
}

const memory = new Map<string, string>()
const adapter: IStorageAdapter = {
  getItem: async (k) => memory.get(k) ?? null,
  setItem: async (k, v) => void memory.set(k, v),
  removeItem: async (k) => void memory.delete(k),
  clear: async () => memory.clear(),
}

let visibility: DocumentVisibilityState = "hidden"
let landed: unknown = null
let dialogRequests = 0
function Activity() {
  landed = useLocation().state
  return <p>activity</p>
}
function DialogRequests() {
  dialogRequests = useMigrationDialogRequest()
  return null
}

const received = (hash: string): CreateAppNotificationInput => ({
  id: `transfer:receive:${hash}`,
  producer: "transferReceive",
  domain: "transfer",
  sourceId: hash,
  title: "Transfer received",
  description: `+$5 from @alice · ${hash}`,
  timestampMs: Date.now(),
  systemIcon: "arrow.down.left",
  severity: "success",
  target: { type: "transfer.txDetail", txHash: hash },
})

const withdrawal = (
  phase: "inflight" | "done",
  description: string,
): CreateAppNotificationInput => ({
  id: `bridge:withdrawal:w1:${phase}`,
  producer: "bridge",
  domain: "bridge",
  sourceId: `bridge:withdrawal:w1:${phase}`,
  title: phase === "done" ? "Withdrawal complete" : "Withdrawal in progress",
  description,
  timestampMs: Date.now(),
  systemIcon: phase === "done" ? "checkmark.circle.fill" : "arrow.up.right",
  severity: phase === "done" ? "success" : "info",
  ...(phase === "inflight" ? { pending: true } : {}),
  target: { type: "bridge.txDetail", bridgeKind: "withdrawal", sourceId: "w1" },
})

const migration = (kind: "run" | "residuals", description: string): CreateAppNotificationInput => ({
  id: `migration:${kind}`,
  producer: "migration",
  domain: "migration",
  sourceId: `migration:${kind}`,
  title: kind === "run" ? "Your upgrade needs you" : "Funds on an old version",
  description,
  timestampMs: Date.now(),
  systemIcon: "clock.arrow.circlepath",
  severity: "info",
  target: { type: `migration.${kind}` },
})

const registration = (live: boolean): CreateAppNotificationInput => ({
  id: `registration:0xacc:0xname${live ? ":live" : ""}`,
  producer: "registration",
  domain: "registration",
  sourceId: "0xsipa",
  title: live ? "Sweeping deposit" : "@alice is registered",
  description: live ? "Moving your funds into the pool" : "Your tag is ready to use",
  timestampMs: Date.now(),
  systemIcon: "arrow.down.left",
  severity: live ? "info" : "success",
  ...(live ? { pending: true } : {}),
  target: live
    ? { type: "registration.pending", tag: "alice" }
    : { type: "bridge.txDetail", bridgeKind: "deposit", sourceId: "0xsipa" },
})

describe("browser notifications", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    vi.stubGlobal("Notification", FakeNotification)
    vi.spyOn(window, "focus").mockImplementation(() => {})
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    })
    FakeNotification.permission = "granted"
    FakeNotification.requestPermission.mockClear()
    FakeNotification.shown = []
    visibility = "hidden"
    landed = null
    localStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "on")
    const store = AppNotificationStore.get(adapter)
    await store.load()
    for (const { id } of store.list()) await store.remove(id)
    await store.createIfAbsent(received("0xold"))
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    delete (navigator as { serviceWorker?: unknown }).serviceWorker
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const mount = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<BrowserNotificationsMount />} />
            <Route path="/activity" element={<Activity />} />
          </Routes>
          <DialogRequests />
        </MemoryRouter>,
      )
    })
  const store = () => AppNotificationStore.get()
  const arrive = (input: CreateAppNotificationInput) =>
    act(async () => void (await store().createIfAbsent(input)))
  const upsert = (input: CreateAppNotificationInput) =>
    act(async () => void (await store().upsert(input)))
  const shownTitles = () => FakeNotification.shown.map((n) => n.title)

  it("shows a new event while hidden, never the backlog, and a click opens its detail", async () => {
    await mount()
    expect(FakeNotification.shown).toHaveLength(0)

    await arrive(received("0xnew"))
    expect(FakeNotification.shown).toHaveLength(1)
    const [n] = FakeNotification.shown
    expect(n.title).toBe("Transfer received")
    expect(n.options).toEqual({
      body: "+$5 from @alice · 0xnew",
      tag: "transfer:receive:0xnew",
      icon: "/favicon.png",
    })

    await act(async () => n.onclick!())
    expect(window.focus).toHaveBeenCalled()
    expect(landed).toMatchObject({ openTxHash: "0xnew" })
    expect(store().get("transfer:receive:0xnew")?.dismissedAt).toBeTruthy()
  })

  it("stays quiet while the page is visible and focused, and shows behind another window", async () => {
    visibility = "visible"
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true)
    await mount()
    await arrive(received("0xseen"))
    expect(FakeNotification.shown).toHaveLength(0)

    focus.mockReturnValue(false)
    await arrive(received("0xbehind"))
    expect(FakeNotification.shown.map((n) => n.options.tag)).toEqual(["transfer:receive:0xbehind"])
  })

  it("stays quiet unless this device turned it on and permission is granted", async () => {
    localStorage.removeItem(BROWSER_NOTIFICATIONS_KEY)
    await mount()
    await arrive(received("0xunset"))
    expect(FakeNotification.shown).toHaveLength(0)

    localStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "off")
    await arrive(received("0xoff"))
    expect(FakeNotification.shown).toHaveLength(0)

    localStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "on")
    FakeNotification.permission = "denied"
    await arrive(received("0xdenied"))
    expect(FakeNotification.shown).toHaveLength(0)

    FakeNotification.permission = "default"
    await arrive(received("0xunasked"))
    expect(FakeNotification.shown).toHaveLength(0)
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
  })

  it("shows events, never live rows, the old-version funds row or an unknown producer", async () => {
    await mount()
    await upsert(withdrawal("inflight", "$5 · Sending to Ethereum"))
    await upsert(registration(true))
    await upsert(migration("residuals", "1 deposit on its way"))
    await arrive({ ...received("0xother"), id: "other:1", producer: "other" })
    expect(FakeNotification.shown).toHaveLength(0)

    await arrive(withdrawal("done", "$5 sent to Ethereum"))
    await arrive(registration(false))
    await upsert(migration("run", "Your upgrade is paused. Open it to continue."))
    expect(shownTitles()).toEqual([
      "Withdrawal complete",
      "@alice is registered",
      "Your upgrade needs you",
    ])
  })

  it("never shows an entry twice: progress, re-upserts and a reload stay quiet", async () => {
    await mount()
    await upsert(withdrawal("inflight", "$5 · Sending to Ethereum"))
    await upsert(withdrawal("inflight", "$5 · Waiting for the network"))
    await act(async () => store().dismiss("bridge:withdrawal:w1:inflight"))
    await arrive(withdrawal("done", "$5 sent to Ethereum"))
    await upsert(migration("run", "Your upgrade is paused. Open it to continue."))
    await upsert(migration("run", "Your upgrade needs another approval. Open it to continue."))
    expect(shownTitles()).toEqual(["Withdrawal complete", "Your upgrade needs you"])

    await act(async () => root.unmount())
    root = createRoot(container)
    await mount()
    await upsert(migration("run", "Your upgrade stopped. Open it to see why and continue."))
    await arrive(withdrawal("done", "$5 sent to Ethereum"))
    expect(FakeNotification.shown).toHaveLength(2)

    await arrive(received("0xafter"))
    expect(FakeNotification.shown).toHaveLength(3)
  })

  it("opens the migration dialog from an upgrade that needs the person, and keeps its row", async () => {
    await mount()
    await upsert(migration("run", "Your upgrade is paused. Open it to continue."))
    const before = dialogRequests
    await act(async () => FakeNotification.shown[0].onclick!())
    expect(dialogRequests).toBe(before + 1)
    expect(landed).toBeNull()
    expect(store().get("migration:run")).toMatchObject({ read: true })
    expect(store().get("migration:run")?.dismissedAt).toBeUndefined()
  })

  it("a phone shows it through the wallet's worker, and the worker's click opens its detail", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID)
    const workers = fakeWorkers()
    await mount()
    await arrive(received("0xphone"))
    expect(workers.register).toHaveBeenCalledWith("/notifications-sw.js", {
      scope: "/notifications-sw/",
    })
    expect(workers.showNotification).toHaveBeenCalledWith("Transfer received", {
      body: "+$5 from @alice · 0xphone",
      tag: "transfer:receive:0xphone",
      icon: "/favicon.png",
      data: { entry: "transfer:receive:0xphone", url: "/activity" },
    })
    expect(FakeNotification.shown).toHaveLength(0)

    const click = new MessageEvent("message", {
      data: { type: "wallet-notification-open", entry: "transfer:receive:0xphone" },
    })
    await act(async () => void workers.dispatchEvent(click))
    expect(landed).toMatchObject({ openTxHash: "0xphone" })
  })

  it("the worker opens a contact's page by its path, and Home for an entry with no route", async () => {
    const workers = fakeWorkers()
    await mount()
    await arrive(contactAddedNotificationInput({ name: "", address: "0xbob", tag: "bob" }, 1))
    await upsert(migration("run", "Your upgrade is paused. Open it to continue."))
    expect(workers.showNotification.mock.calls.map(([, options]) => options.data)).toEqual([
      { entry: "contact:added:0xbob", url: "/contacts/bob" },
      { entry: "migration:run", url: "/" },
    ])
  })

  it("falls back to a page notification, and a refused one fails quietly", async () => {
    const workers = fakeWorkers()
    workers.showNotification.mockRejectedValue(new TypeError("No active registration"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await mount()
    await arrive(received("0xfallback"))
    expect(FakeNotification.shown.map((n) => n.options.tag)).toEqual([
      "transfer:receive:0xfallback",
    ])

    delete (navigator as { serviceWorker?: unknown }).serviceWorker
    class Refused {
      static permission = "granted"
      constructor() {
        throw new TypeError("Illegal constructor")
      }
    }
    vi.stubGlobal("Notification", Refused)
    await arrive(received("0xrefused"))
    expect(warn).toHaveBeenCalledWith("[browserNotifications] not shown:", expect.any(TypeError))
  })

  it("the bell's card asks only from a tap, and records the answer", async () => {
    localStorage.removeItem(BROWSER_NOTIFICATIONS_KEY)
    FakeNotification.permission = "default"
    FakeNotification.requestPermission.mockImplementation(async () => {
      FakeNotification.permission = "granted"
      return "granted"
    })
    await act(async () => root.render(<BrowserNotificationsCard />))
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    expect(container.textContent).toContain("Turn on browser notifications")

    await act(async () =>
      container.querySelector<HTMLButtonElement>(".ww-notifications__row")!.click(),
    )
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(BROWSER_NOTIFICATIONS_KEY)).toBe("on")
    expect(container.textContent).toBe("")
  })

  it("Not now hides the card for this device without asking the browser", async () => {
    localStorage.removeItem(BROWSER_NOTIFICATIONS_KEY)
    FakeNotification.permission = "default"
    await act(async () => root.render(<BrowserNotificationsCard />))
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Not now"]')!.click(),
    )
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    expect(localStorage.getItem(BROWSER_NOTIFICATIONS_KEY)).toBe("off")
    expect(container.textContent).toBe("")
  })
})

describe("notifiesSystem", () => {
  const entry = (input: CreateAppNotificationInput | null): AppNotificationEntry => ({
    read: false,
    ...input!,
  })
  const op = (patch: Partial<OperationRecord>): OperationRecord => ({
    operationId: "op-1",
    flow: "send",
    summary: "$25 to @alice",
    scope: null,
    state: "settled",
    startedAt: 1,
    endedAt: 2,
    txHash: "0x1",
    ...patch,
  })

  it("notifies the wallet's own failures and reorg outcomes, as their producers write them", () => {
    expect(notifiesSystem(operationEntry(op({}))!)).toBe(false)
    expect(notifiesSystem(operationEntry(op({ state: "failed", txHash: undefined }))!)).toBe(true)
    const failed = reorgNotificationInput({ type: "failed", txHash: "0x2" }, 1)
    const exit = reorgNotificationInput({ type: "exit-required", txHash: "0x2" }, 1)
    expect(notifiesSystem(entry(failed))).toBe(true)
    expect(notifiesSystem(entry(exit))).toBe(true)
  })

  it("leaves live rows and status rows in the bell", () => {
    expect(notifiesSystem(entry(withdrawal("inflight", "$5")))).toBe(false)
    expect(notifiesSystem(entry(registration(true)))).toBe(false)
    expect(notifiesSystem(entry(migration("residuals", "1 deposit on its way")))).toBe(false)
  })
})

describe("notifications worker", () => {
  function load(windows: { url: string }[]) {
    const handlers: Record<string, (event: unknown) => void> = {}
    const clients = windows.map((w) => ({
      ...w,
      focus: vi.fn(async () => {}),
      postMessage: vi.fn(),
    }))
    const self = {
      location: new URL("https://wallet.test/notifications-sw.js"),
      addEventListener: (type: string, fn: (event: unknown) => void) => (handlers[type] = fn),
      clients: { matchAll: vi.fn(async () => clients), openWindow: vi.fn(async () => null) },
    }
    new Function("self", readFileSync("public/notifications-sw.js", "utf8"))(self)
    const click = async () => {
      let done: Promise<unknown> = Promise.resolve()
      const close = vi.fn()
      handlers.notificationclick({
        notification: { close, data: { entry: "transfer:receive:0xabc", url: "/activity" } },
        waitUntil: (p: Promise<unknown>) => (done = p),
      })
      await done
      return close
    }
    return { self, clients, click }
  }

  it("focuses a wallet tab and hands it the entry", async () => {
    const { self, clients, click } = load([{ url: "https://wallet.test/" }])
    expect(await click()).toHaveBeenCalled()
    expect(clients[0].focus).toHaveBeenCalled()
    expect(clients[0].postMessage).toHaveBeenCalledWith({
      type: "wallet-notification-open",
      entry: "transfer:receive:0xabc",
    })
    expect(self.clients.openWindow).not.toHaveBeenCalled()
  })

  it("opens the entry's path when no wallet tab is left", async () => {
    const { self, click } = load([])
    await click()
    expect(self.clients.openWindow).toHaveBeenCalledWith("https://wallet.test/activity")
  })
})
