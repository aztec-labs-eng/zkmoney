/**
 * Browser notifications: a new bell entry shows a system notification only while the page is hidden
 * or out of focus, permission is granted and this device has not opted out; a click opens the entry's route. Phones
 * show it through the wallet's worker. The permission is asked only from the bell's card or the
 * Settings toggle, and neither shows where the browser cannot deliver.
 */
import { readFileSync } from "node:fs"
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { bootPriority, type NotificationEvent } from "@obsidion/front-core"
import {
  BROWSER_NOTIFICATIONS_ASKED_KEY,
  BROWSER_NOTIFICATIONS_KEY,
  BrowserNotificationsCard,
  BrowserNotificationsRow,
} from "../../../src/features/notifications/browserNotifications"
import { BrowserNotificationsMount } from "../../../src/features/notifications/BrowserNotificationsMount"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import { activeAccount, closeSession, openSession, session } from "../../../src/platform/session"
import { notificationText } from "../../../src/ui/notificationText"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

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
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) Version/18.4 Mobile/15E148 Safari"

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

let visibility: DocumentVisibilityState = "hidden"
let landed: unknown = null
function Activity() {
  landed = useLocation().pathname
  return <p>contact</p>
}

const contact = (id: string): NotificationEvent => ({
  id,
  at: Date.now(),
  kind: "contactAdded",
  data: { address: id, contactId: id },
})

/** What the bell words a contact entry as. */
const words = (id: string) => notificationText({ about: { kind: "event", event: contact(id) } })

describe("browser notifications", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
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
    // The bell lists entries once the boot's history replay is in.
    bootPriority.notesSynced()
    bootPriority.depositsReplayed()
    bootPriority.historyReplayed()
    await bootPriority.whenReady("notifications")
    openSession(activeAccount())
    await session().notifications.record(contact("0xold"))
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
    closeSession()
  })

  const mount = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/"]}>
          <Routes>
            <Route path="/" element={<BrowserNotificationsMount />} />
            <Route path="/contacts/:id" element={<Activity />} />
          </Routes>
        </MemoryRouter>,
      )
    })
  const arrive = (id: string) =>
    act(async () => void (await session().notifications.record(contact(id))))

  it("shows a new entry while hidden, never the backlog, and a click opens its route", async () => {
    await mount()
    expect(FakeNotification.shown).toHaveLength(0)

    await arrive("0xnew")
    expect(FakeNotification.shown).toHaveLength(1)
    const [n] = FakeNotification.shown
    expect(n.title).toBe(words("0xnew").title)
    expect(n.options).toEqual({ body: words("0xnew").description, tag: "0xnew" })

    await act(async () => n.onclick!())
    expect(window.focus).toHaveBeenCalled()
    expect(landed).toBe("/contacts/0xnew")
    expect(session().notifications.state.get().get("0xnew")?.dismissedAt).toBeTruthy()
  })

  it("stays quiet while the page is visible and focused", async () => {
    visibility = "visible"
    vi.spyOn(document, "hasFocus").mockReturnValue(true)
    await mount()
    await arrive("0xseen")
    expect(FakeNotification.shown).toHaveLength(0)
  })

  it("shows a new entry while visible in a window that does not have focus", async () => {
    visibility = "visible"
    vi.spyOn(document, "hasFocus").mockReturnValue(false)
    await mount()
    await arrive("0xbehind")
    expect(FakeNotification.shown.map((n) => n.options.tag)).toEqual(["0xbehind"])
  })

  it("stays quiet when this device opted out or permission is not granted", async () => {
    walletStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "off")
    await mount()
    await arrive("0xoff")
    expect(FakeNotification.shown).toHaveLength(0)

    walletStorage.setItem(BROWSER_NOTIFICATIONS_KEY, "on")
    FakeNotification.permission = "denied"
    await arrive("0xdenied")
    expect(FakeNotification.shown).toHaveLength(0)
  })

  it("the bell card asks once, from a tap, and records the choice", async () => {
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
    expect(walletStorage.getItem(BROWSER_NOTIFICATIONS_KEY)).toBe("on")
    expect(container.textContent).toBe("")
  })

  it("Not now hides the card without asking the browser", async () => {
    FakeNotification.permission = "default"
    await act(async () => root.render(<BrowserNotificationsCard />))
    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Not now"]')!.click(),
    )
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled()
    expect(walletStorage.getItem(BROWSER_NOTIFICATIONS_ASKED_KEY)).toBe("1")
    expect(container.textContent).toBe("")
  })

  it("the Settings toggle turns this device off and on", async () => {
    await act(async () => root.render(<BrowserNotificationsRow />))
    const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]')!
    expect(toggle().getAttribute("aria-checked")).toBe("true")

    await act(async () => toggle().click())
    await act(async () => walletStorage.flush())
    expect(walletStorage.getItem(BROWSER_NOTIFICATIONS_KEY)).toBe("off")
    expect(toggle().getAttribute("aria-checked")).toBe("false")

    await act(async () => toggle().click())
    await act(async () => walletStorage.flush())
    expect(toggle().getAttribute("aria-checked")).toBe("true")
  })

  it("a phone shows it through the wallet's worker, and the worker's click opens its route", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID)
    const workers = fakeWorkers()
    await mount()
    await arrive("0xphone")
    expect(workers.register).toHaveBeenCalledWith("/notifications-sw.js", {
      scope: "/notifications-sw/",
    })
    expect(workers.showNotification).toHaveBeenCalledWith(words("0xphone").title, {
      body: words("0xphone").description,
      tag: "0xphone",
      data: { entry: "0xphone", url: "/contacts/0xphone" },
    })
    expect(FakeNotification.shown).toHaveLength(0)

    const click = new MessageEvent("message", {
      data: { type: "wallet-notification-open", entry: "0xphone" },
    })
    await act(async () => void workers.dispatchEvent(click))
    expect(landed).toBe("/contacts/0xphone")
  })

  it("falls back to a page notification, and a refused one fails quietly", async () => {
    const workers = fakeWorkers()
    workers.showNotification.mockRejectedValue(new TypeError("No active registration"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await mount()
    await arrive("0xfallback")
    expect(FakeNotification.shown.map((n) => n.options.tag)).toEqual(["0xfallback"])

    delete (navigator as { serviceWorker?: unknown }).serviceWorker
    class Refused {
      static permission = "granted"
      constructor() {
        throw new TypeError("Illegal constructor")
      }
    }
    vi.stubGlobal("Notification", Refused)
    await arrive("0xrefused")
    expect(warn).toHaveBeenCalledWith("[browserNotifications] not shown:", expect.any(TypeError))
  })

  it("offers nothing where the browser cannot deliver", async () => {
    FakeNotification.permission = "default"
    const offered = async () => {
      await act(async () =>
        root.render(
          <>
            <BrowserNotificationsRow />
            <BrowserNotificationsCard />
          </>,
        ),
      )
      return container.innerHTML !== ""
    }
    expect(await offered()).toBe(true)

    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ANDROID)
    expect(await offered()).toBe(false)

    ua.mockReturnValue(IPHONE)
    fakeWorkers()
    expect(await offered()).toBe(false)

    ua.mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) Chrome/129.0")
    vi.stubGlobal("Notification", undefined)
    delete (window as { Notification?: unknown }).Notification
    expect(await offered()).toBe(false)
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
        notification: { close, data: { entry: "0xabc", url: "/activity" } },
        waitUntil: (p: Promise<unknown>) => (done = p),
      })
      await done
      return close
    }
    return { self, clients, click }
  }

  it("focuses a wallet tab, never the campaign's, and hands it the entry", async () => {
    const { self, clients, click } = load([
      { url: "https://wallet.test/launch" },
      { url: "https://wallet.test/" },
    ])
    expect(await click()).toHaveBeenCalled()
    expect(clients[0].focus).not.toHaveBeenCalled()
    expect(clients[1].focus).toHaveBeenCalled()
    expect(clients[1].postMessage).toHaveBeenCalledWith({
      type: "wallet-notification-open",
      entry: "0xabc",
    })
    expect(self.clients.openWindow).not.toHaveBeenCalled()
  })

  it("opens the entry's path when no wallet tab is left", async () => {
    const { self, click } = load([])
    await click()
    expect(self.clients.openWindow).toHaveBeenCalledWith("https://wallet.test/activity")
  })
})
