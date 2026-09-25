import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/web-ds", () => ({
  GradientInitialAvatar: () => null,
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  GradientToggle: () => null,
  Icon: () => null,
  IconCircle: () => null,
  RowChevron: () => null,
  SettingsRow: ({ label, onClick }: { label: string; onClick?: () => void }) => (
    <button onClick={onClick}>{label}</button>
  ),
  TopNavIconButton: ({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
}))
vi.mock("@obsidion/front-core", () => ({
  useConfigValue: () => ({ value: false, setValue: vi.fn() }),
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "sandbox" }) }))
vi.mock("../src/features/identity/walletIdentity", () => ({ loadWalletIdentity: () => undefined }))
vi.mock("../src/lib/analytics", () => ({ appVersion: "0.0.0" }))
vi.mock("../src/ui/prefs", () => ({ useHideBalances: () => [false, vi.fn()] }))
vi.mock("../src/ui/FeedbackModals", () => ({
  BugReportModal: () => null,
  FeedbackModal: () => null,
}))
vi.mock("../src/features/allowance/AllowanceSheet", () => ({ AllowanceSheet: () => null }))
vi.mock("../src/ui/ContractAddressesModal", () => ({ ContractAddressesModal: () => null }))
vi.mock("../src/ui/ResetScreen", () => ({ RESET_PATH: "/reset" }))
// The wallet container reads the chain; the row only needs a real sheet to open and close.
vi.mock("../src/features/limits/AboutLimitsSheet", async () => {
  const { Modal } = await import("../src/ui/Modal")
  return {
    WalletAboutLimitsSheet: ({ onClose }: { onClose: () => void }) => (
      <Modal title="About limits" onClose={onClose}>
        <div data-testid="about-limits-sheet" />
      </Modal>
    ),
  }
})

const { SettingsScreen } = await import("../src/ui/screens/SettingsScreen")

let root: Root
let container: HTMLDivElement

beforeEach(async () => {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(<SettingsScreen />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const row = () =>
  [...container.querySelectorAll("button")].find((el) => el.textContent === "Limits")!
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[aria-label="About limits"]')

describe("SettingsScreen Limits row", () => {
  it("opens the About limits sheet and returns focus to the row on Escape", async () => {
    row().focus()
    await act(async () => row().click())
    expect(dialog()?.open).toBe(true)
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
    })
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(row())
  })

  it("closes from the sheet's Close button", async () => {
    await act(async () => row().click())
    await act(async () =>
      dialog()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click(),
    )
    expect(dialog()).toBeNull()
  })
})
