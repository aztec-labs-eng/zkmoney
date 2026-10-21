import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  ComingSoonPill: () => null,
  GradientInitialAvatar: () => null,
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  GradientToggle: ({ isOn, onChange }: { isOn: boolean; onChange: (on: boolean) => void }) => (
    <button role="switch" aria-checked={isOn} onClick={() => onChange(!isOn)} />
  ),
  Icon: () => null,
  IconCircle: () => null,
  RowChevron: () => null,
  SettingsRow: ({
    label,
    description,
    trailing,
  }: {
    label: string
    description?: React.ReactNode
    trailing?: React.ReactNode
  }) => (
    <div data-row={label}>
      {description}
      {trailing}
    </div>
  ),
}))
// The real module underneath: this screen's import chain reads storage keys from it at import.
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useConfigValue: () => ({ value: false, setValue: vi.fn() }),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity: () => undefined }))
vi.mock("../src/features/onboarding/openRegistration", () => ({
  useNameClaimPending: () => false,
  useRegistrationTagChangeable: () => false,
}))
vi.mock("../src/features/onboarding/ChooseNameSheet", () => ({ ChooseNameSheet: () => null }))
vi.mock("../src/lib/analytics", () => ({ appVersion: "0.0.0" }))
vi.mock("../src/ui/prefs", () => ({ useHideBalances: () => [false, vi.fn()] }))
vi.mock("../src/ui/FeedbackModals", () => ({
  BugReportModal: () => null,
  FeedbackModal: () => null,
}))
vi.mock("../src/features/allowance/useSponsoredAllowance", () => ({
  useSponsoredAllowance: () => ({ snapshot: { status: "loading", scope: "s" }, refresh: vi.fn() }),
}))
vi.mock("../src/features/limits/AboutLimitsSheet", () => ({ WalletAboutLimitsSheet: () => null }))
vi.mock("../src/ui/ContractAddressesModal", () => ({ ContractAddressesModal: () => null }))
vi.mock("../src/dev/ConfigProfileModal", () => ({ ConfigProfileModal: () => null }))
vi.mock("../src/ui/EndpointsModal", () => ({
  EndpointsModal: () => null,
  customEndpointsLabel: () => undefined,
}))
vi.mock("../src/ui/ResetScreen", () => ({ RESET_PATH: "/reset" }))
vi.mock("../src/features/deposit/StrandedRecoveryModal", () => ({
  StrandedRecoveryModal: () => null,
}))
vi.mock("../src/features/requests/useNonContactRequests", () => ({
  useNonContactRequests: () => ({ requests: [], allowed: true, setAllowed: vi.fn() }),
}))

const { SettingsScreen } = await import("../src/ui/screens/SettingsScreen")
const { BROWSER_NOTIFICATIONS_KEY } = await import(
  "../src/features/notifications/browserNotifications"
)

const ROW = "Browser notifications"
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) Version/18.4 Mobile/15E148 Safari"

const browser = {
  permission: "default" as NotificationPermission,
  answer: "granted" as NotificationPermission,
}
const requestPermission = vi.fn(async () => (browser.permission = browser.answer))

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  browser.permission = "default"
  browser.answer = "granted"
  requestPermission.mockClear()
  vi.stubGlobal("Notification", {
    get permission() {
      return browser.permission
    },
    requestPermission,
  })
  localStorage.removeItem(BROWSER_NOTIFICATIONS_KEY)
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  delete (navigator as { standalone?: boolean }).standalone
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const mount = () =>
  act(async () =>
    root.render(
      <MemoryRouter>
        <SettingsScreen />
      </MemoryRouter>,
    ),
  )
const row = () => container.querySelector(`[data-row="${ROW}"]`)
const toggle = () => row()!.querySelector<HTMLButtonElement>('[role="switch"]')!

describe("SettingsScreen Browser notifications row", () => {
  it("sits in General after the usage data toggle, and asks nothing on load", async () => {
    await mount()
    const rows = [...container.querySelectorAll("[data-row]")].map((el) =>
      el.getAttribute("data-row"),
    )
    expect(rows.indexOf(ROW)).toBe(rows.indexOf("Share anonymous usage data") + 1)
    expect(toggle().getAttribute("aria-checked")).toBe("false")
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it("asks the browser from the tap that turns it on, and off records this device's choice", async () => {
    await mount()
    await act(async () => toggle().click())
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(toggle().getAttribute("aria-checked")).toBe("true")

    await act(async () => toggle().click())
    expect(localStorage.getItem(BROWSER_NOTIFICATIONS_KEY)).toBe("off")
    expect(toggle().getAttribute("aria-checked")).toBe("false")

    await act(async () => toggle().click())
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(toggle().getAttribute("aria-checked")).toBe("true")
  })

  it("says where to allow it once the browser blocks it", async () => {
    browser.answer = "denied"
    await mount()
    expect(row()!.textContent).toBe("")
    await act(async () => toggle().click())
    expect(row()!.textContent).toBe("Blocked by this browser. Allow it in site settings.")
    expect(toggle().getAttribute("aria-checked")).toBe("false")

    await act(async () => toggle().click())
    expect(requestPermission).toHaveBeenCalledTimes(1)
  })

  it("is hidden where the browser cannot deliver: iPhone, home-screen app included", async () => {
    const ua = vi.spyOn(navigator, "userAgent", "get").mockReturnValue(IPHONE)
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {} })
    try {
      await mount()
      expect(row()).toBeNull()

      Object.defineProperty(navigator, "standalone", { configurable: true, value: true })
      await mount()
      expect(row()).toBeNull()

      ua.mockRestore()
      await mount()
      expect(row()).not.toBeNull()

      vi.stubGlobal("Notification", undefined)
      delete (window as { Notification?: unknown }).Notification
      await mount()
      expect(row()).toBeNull()
    } finally {
      delete (navigator as { serviceWorker?: unknown }).serviceWorker
    }
  })
})
