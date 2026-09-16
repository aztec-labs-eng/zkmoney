import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  resyncWallet: vi.fn(async () => {}),
  showReportableError: vi.fn(),
  resume: vi.fn(),
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  RowChevron: () => null,
  TopNavIconButton: ({ onClick, ariaLabel }: { onClick: () => void; ariaLabel: string }) => (
    <button aria-label={ariaLabel} onClick={onClick} />
  ),
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
    isLoading,
  }: {
    title: string
    onClick: () => void
    isDisabled?: boolean
    isLoading?: boolean
  }) => (
    <button onClick={onClick} disabled={isDisabled || isLoading}>
      {title}
    </button>
  ),
  SettingsRow: ({
    label,
    onClick,
    disabled,
  }: {
    label: string
    onClick?: () => void
    disabled?: boolean
  }) => (
    <button onClick={onClick} disabled={disabled}>
      {label}
    </button>
  ),
}))
vi.mock("@obsidion/front-core", () => ({
  WalletSyncCoordinator: { resume: m.resume },
  balanceScope: (network: string, addr: string) => `${network}:${addr}`,
  getActiveNetworkId: () => "net",
  useAccountContext: () => ({
    obsidionAccount: { getCompleteAddress: () => ({ toString: () => "0xcomplete" }) },
  }),
  useAztecContext: () => ({ currentNetwork: { type: "sandbox" } }),
}))
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children, label }: { children: React.ReactNode; label: string }) => (
    <div role="dialog" aria-label={label}>
      {children}
    </div>
  ),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: m.showReportableError }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ address: "0xme", handle: "me" }),
}))
// The real proving gate: the resync must wait out a background proof and run as a user flow.
import { runUserFlow, trackBackgroundProve } from "../src/features/provingGate"
vi.mock("../src/features/settings/resyncWallet", () => ({ resyncWallet: m.resyncWallet }))

import { ResyncWalletRow } from "../src/features/settings/ResyncWalletRow"

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  m.resyncWallet.mockReset().mockResolvedValue(undefined)
  m.showReportableError.mockReset()
  m.resume.mockReset()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

const render = (state?: unknown) =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={[{ pathname: "/settings", state }]}>
        <Routes>
          <Route path="settings" element={<ResyncWalletRow />} />
        </Routes>
      </MemoryRouter>,
    ),
  )
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((b) => b.textContent === label)
const dialog = () => container.querySelector('[role="dialog"][aria-label="Resync wallet"]')

describe("ResyncWalletRow", () => {
  it("renders the row and opens the confirm sheet, whose confirm runs the resync for the active scope", async () => {
    await render()
    expect(button("Resync wallet")).toBeDefined()
    expect(dialog()).toBeNull()

    await act(async () => button("Resync wallet")!.click())
    expect(dialog()?.textContent).toContain("passkey, identity and contacts are kept")

    await act(async () => button("Resync")!.click())
    expect(m.resyncWallet).toHaveBeenCalledWith({
      scope: "sandbox:0xcomplete",
      networkId: "net",
      accountAddress: "0xme",
    })
  })

  it("opens the sheet straight from the notification's router state", async () => {
    await render({ openResync: true })
    expect(dialog()).not.toBeNull()
  })

  it("a failed resync lifts the quiescence and asks for a reload", async () => {
    m.resyncWallet.mockRejectedValueOnce(new Error("pool busy"))
    await render({ openResync: true })

    await act(async () => button("Resync")!.click())

    expect(m.resume).toHaveBeenCalledTimes(1)
    const alert = container.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain("Resync failed: pool busy")
    expect(alert?.textContent).toContain("Reload the page")
    expect(button("Reload")).toBeDefined()
    expect(button("Resync")).toBeUndefined()
  })

  it("refuses while a payment is proving", async () => {
    let release!: () => void
    const flow = runUserFlow(() => new Promise<void>((r) => (release = r)))
    await render({ openResync: true })

    await act(async () => button("Resync")!.click())

    expect(m.resyncWallet).not.toHaveBeenCalled()
    expect(m.showReportableError).toHaveBeenCalledWith(
      expect.any(Error),
      "settings:resync",
      expect.objectContaining({ title: "Resync unavailable" }),
    )
    release()
    await flow
  })

  it("waits out a background proof before resetting and hides the close control meanwhile", async () => {
    let finishProof!: () => void
    void trackBackgroundProve(() => new Promise<void>((r) => (finishProof = r)))
    await render({ openResync: true })

    await act(async () => button("Resync")!.click())
    expect(m.resyncWallet).not.toHaveBeenCalled()
    expect(container.querySelector('[aria-label="Close"]')).toBeNull()

    await act(async () => {
      finishProof()
    })
    expect(m.resyncWallet).toHaveBeenCalledTimes(1)
  })
})
