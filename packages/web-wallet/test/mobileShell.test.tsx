import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ unlocked: true, phone: true, listeners: new Set<() => void>() }))
vi.mock("@obsidion/front-core", () => ({
  useAccountContext: () => ({ obsidionAccount: state.unlocked ? {} : undefined }),
  useAppNotifications: () => ({
    entries: [],
    hydrated: false,
    unreadCount: 0,
    markAllRead: vi.fn(),
  }),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientInitialAvatar: () => null,
  Icon: () => null,
  Toast: () => null,
  ZkMoneyRoot: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("../src/dev/demoFlag", () => ({ isDemoMode: () => false }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "alice", address: "0x123" }),
}))
vi.mock("../src/features/identity/logout", () => ({ logout: vi.fn() }))
vi.mock("../src/features/contacts/TagSearchBar", () => ({
  TagSearchBar: ({ autoFocus, onDismiss }: { autoFocus?: boolean; onDismiss?: () => void }) => (
    <input
      aria-label="Search @tag"
      autoFocus={autoFocus}
      onKeyDown={(e) => e.key === "Escape" && onDismiss?.()}
    />
  ),
}))
vi.mock("../src/features/contacts/ShareTagModal", () => ({
  ShareTagModal: () => <div role="dialog" aria-label="Share @tag" />,
}))
vi.mock("../src/ui/LogoutModal", () => ({
  LogoutModal: () => <div role="dialog" aria-label="Logout" />,
}))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
import { SidebarLayout, useShellActions } from "../src/ui/AppShell"

let host: HTMLDivElement
let root: Root
function Page() {
  const navigate = useNavigate()
  const { openMenu } = useShellActions()
  return (
    <>
      <button onClick={() => navigate("/contacts")}>Go to contacts</button>
      <button onClick={openMenu}>Page menu</button>
    </>
  )
}
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === label,
  )!
const click = (label: string) =>
  act(() => {
    button(label).focus()
    button(label).click()
  })
const menu = () => host.querySelector<HTMLDialogElement>("dialog")
const render = (path = "/") =>
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<SidebarLayout />}>
            <Route path="*" element={<Page />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )
  })
beforeEach(() => {
  state.phone = true
  state.unlocked = true
  state.listeners.clear()
  vi.stubGlobal("matchMedia", () => ({
    matches: state.phone,
    addEventListener: (_: string, fn: () => void) => state.listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => state.listeners.delete(fn),
  }))
  // Browser checks cover native focus containment, which jsdom does not implement.
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList)
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function () {
    this.open = false
  }
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  document.documentElement.style.overflow = ""
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe("phone shell", () => {
  it("focuses expanded search and returns to its trigger on Escape", () => {
    render()
    expect(host.querySelector("input")).toBeNull()
    click("Open search")
    expect(document.activeElement).toBe(host.querySelector("input"))
    act(() =>
      host
        .querySelector("input")!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    )
    expect(host.querySelector("input")).toBeNull()
    expect(document.activeElement).toBe(button("Open search"))
  })
  it("closes search, enters the menu, and restores focus and scrolling on Escape", () => {
    document.documentElement.style.overflow = "clip"
    render()
    click("Open search")
    click("Open menu")
    expect(host.querySelector("input")).toBeNull()
    expect(menu()?.open).toBe(true)
    expect(document.documentElement.style.overflow).toBe("hidden")
    expect(document.activeElement).toBe(button("Close menu"))
    act(() => menu()!.dispatchEvent(new Event("cancel", { cancelable: true })))
    expect(menu()).toBeNull()
    expect(document.documentElement.style.overflow).toBe("clip")
    expect(document.activeElement).toBe(button("Open menu"))
  })
  it("releases the menu before Share mounts", () => {
    render()
    click("Open menu")
    click("Share @tag")
    expect(menu()).toBeNull()
    expect(document.documentElement.style.overflow).toBe("")
    expect(host.querySelector('[role="dialog"][aria-label="Share @tag"]')).not.toBeNull()
  })
  it("closes on navigation and lets Contacts own the phone header", () => {
    render()
    click("Open menu")
    click("Contacts")
    expect(menu()).toBeNull()
    expect(button("Open search")).toBeUndefined()
    expect(button("Account settings")).toBeUndefined()
    click("Page menu")
    expect(menu()?.open).toBe(true)
  })
  it("cleans up across the breakpoint and keeps desktop Contacts search", () => {
    render("/contacts")
    click("Page menu")
    act(() => {
      state.phone = false
      state.listeners.forEach((fn) => fn())
    })
    expect(menu()).toBeNull()
    expect(document.documentElement.style.overflow).toBe("")
    expect(host.querySelector("input")).not.toBeNull()
    expect(document.activeElement).toBe(button("Page menu"))
    act(() => {
      state.phone = true
      state.listeners.forEach((fn) => fn())
    })
    expect(menu()).toBeNull()
    expect(host.querySelector("input")).toBeNull()
  })
  it("does not expose identity or notifications above the phone unlock gate", () => {
    state.unlocked = false
    render()
    expect(button("Account settings")).toBeUndefined()
    expect(button("Notifications")).toBeUndefined()
    expect(button("Open menu")).toBeDefined()
  })
  it("restores scrolling and subscriptions when unmounted with the menu open", () => {
    render()
    click("Open menu")
    act(() => root.render(null))
    expect(document.documentElement.style.overflow).toBe("")
    expect(state.listeners.size).toBe(0)
  })
})
