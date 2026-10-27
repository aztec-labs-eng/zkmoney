import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const savings = vi.hoisted(() => ({
  available: true,
  enabled: false,
  setValue: vi.fn(async (_key: string, _value: unknown) => {}),
}))
vi.mock("@obsidion/web-ds", () => ({
  ComingSoonPill: ({ label }: { label: string }) => <span>{label}</span>,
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
  useConfigValue: (key: string) => ({
    value: key === "savingsBuffer" ? "250" : key === "savingsSuggestions" ? savings.enabled : false,
    setValue: (value: unknown) => savings.setValue(key, value),
  }),
  useSavings: () => ({ available: savings.available }),
  useBalance: () => ({ walletAsset: { balanceAtomic: 7n }, assetsLoaded: true }),
}))
vi.mock("../src/features/savings/SavingsDefaultSheet", () => ({
  SavingsDefaultSheet: ({ main }: { main?: bigint }) => (
    <div data-testid="savings-sheet">{String(main)}</div>
  ),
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
vi.mock("../src/dev/ConfigProfileModal", () => ({ ConfigProfileModal: () => null }))
vi.mock("../src/features/deposit/StrandedRecoveryModal", () => ({
  StrandedRecoveryModal: () => null,
}))
const inbox = vi.hoisted(() => ({
  requests: [] as { id: string }[],
  allowed: true,
  setAllowed: vi.fn(async (_on: boolean) => {}),
}))
vi.mock("../src/features/requests/useNonContactRequests", () => ({
  useNonContactRequests: () => inbox,
}))

const { SettingsScreen } = await import("../src/ui/screens/SettingsScreen")

const ROW = "Suggest moving idle funds to Savings"

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  savings.available = true
  savings.enabled = false
  savings.setValue.mockClear()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const mount = () =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/settings"]}>
        <Routes>
          <Route path="/settings" element={<SettingsScreen />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
const row = () => container.querySelector(`[data-row="${ROW}"]`)
const toggle = () => row()!.querySelector<HTMLButtonElement>('[role="switch"]')!
const sheet = () => container.querySelector('[data-testid="savings-sheet"]')

describe("SettingsScreen Savings row", () => {
  it("is absent without Savings", async () => {
    savings.available = false
    await mount()
    expect(row()).toBeNull()
  })

  it("turns on through the sheet that shows the costs, never directly", async () => {
    await mount()
    expect(row()!.textContent).toContain("Off. Nothing moves to Savings unless you move it.")
    await act(async () => toggle().click())
    expect(savings.setValue).not.toHaveBeenCalled()
    expect(sheet()?.textContent).toBe("7")
  })

  it("names the buffer while on, changes it through the sheet, and turns off directly", async () => {
    savings.enabled = true
    await mount()
    expect(row()!.textContent).toContain(
      "Home suggests a move when Main Account stays above $250 for 7 days. You confirm every move.",
    )
    const change = [...row()!.querySelectorAll("button")].find(
      (b) => b.textContent === "Change amount",
    )!
    await act(async () => change.click())
    expect(sheet()).not.toBeNull()
    await act(async () => toggle().click())
    expect(savings.setValue).toHaveBeenCalledWith("savingsSuggestions", false)
  })
})
