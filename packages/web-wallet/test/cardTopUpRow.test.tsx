/**
 * The home card's "Top up card" row: shown once an ether.fi Cash address is saved, it opens the
 * withdrawal to that address on the last asset with presets, follows the latest top-up, and keeps
 * the user's reminder.
 */
import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WithdrawalRecord } from "@obsidion/front-core"

const CASH = "0x1111111111111111111111111111111111111111"
const state = vi.hoisted(() => ({
  available: true as boolean | undefined,
  saved: null as string | null | undefined,
  records: [] as object[],
}))
const modal = vi.hoisted(() => vi.fn())
const fireEvent = vi.hoisted(() => vi.fn())
const navigate = vi.hoisted(() => vi.fn())

const stored = vi.hoisted(() => new Map<string, string>())
vi.mock("../src/platform/storage/walletStorage", () => ({
  walletStorage: {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  },
}))
vi.mock("../src/lib/analytics", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fireEvent,
}))
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}))
vi.mock("../src/features/actionGate", () => ({
  useActionGuard: () => (_action: string, run: () => void) => run(),
}))
vi.mock("../src/features/withdraw/etherfi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/withdraw/etherfi")>()),
  useEtherfiAvailable: () => state.available,
  useSavedEtherfiAddress: () => state.saved,
}))
vi.mock("../src/features/withdraw/useWithdrawals", () => ({
  useWithdrawals: () => ({ records: state.records, hydrated: true, checkAgain: vi.fn() }),
}))
vi.mock("../src/features/withdraw/WithdrawToWalletModal", () => ({
  WithdrawToWalletModal: (props: object) => {
    modal(props)
    return <p data-modal />
  },
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  TopNavIconButton: () => null,
}))

const { CardTopUpRow } = await import("../src/features/withdraw/CardTopUpRow")
const { saveTopUpReminder } = await import("../src/features/withdraw/cardTopUp")

const record = (patch: Partial<WithdrawalRecord>) =>
  ({
    localId: "w1",
    recipient: CASH,
    recipientProvenance: "saved-recipient",
    amount: "50.1",
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "done",
    startTime: Date.now() - 60_000,
    ...patch,
  } as WithdrawalRecord)

describe("CardTopUpRow", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const row = () =>
    Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.startsWith("Top up card"),
    )!
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter>
          <CardTopUpRow />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    state.available = true
    state.saved = CASH
    state.records = []
    modal.mockClear()
    fireEvent.mockClear()
    navigate.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    saveTopUpReminder(undefined)
  })

  it("stays hidden without a saved address or where the route is not offered", async () => {
    state.saved = null
    await render()
    expect(text()).toBe("")
    state.saved = CASH
    state.available = false
    await render()
    expect(text()).toBe("")
  })

  it("names the saved address and opens the top-up on the last asset with presets", async () => {
    state.records = [
      record({ swapOutput: "USDT", startTime: Date.now() - 3 * 24 * 60 * 60 * 1000 }),
    ]
    await render()
    expect(text()).toContain("ether.fi Cash · 0x11111…11111")
    await click(row())
    expect(fireEvent).toHaveBeenCalledWith("withdraw_opened", { method: "card" })
    expect(modal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        recipient: CASH,
        walletName: "ether.fi Cash",
        receiveAsset: "USDT",
        receiveAssets: ["USDC", "USDT"],
        topUp: { presets: [25, 50, 100, 250] },
      }),
    )
    const { onDone } = modal.mock.lastCall![0] as { onDone: () => void }
    await act(async () => onDone())
    expect(container.querySelector("[data-modal]")).toBeNull()
  })

  it("follows a top-up on its way, then its arrival", async () => {
    state.records = [
      record({
        phase: "swapping",
        swapOutput: "USDC",
        swapEstimatedOut: "49800000",
        swapOutputDecimals: 6,
      }),
    ]
    await render()
    expect(text()).toContain("49.8 USDC on its way")
    state.records = [
      record({
        phase: "done",
        endTime: Date.now(),
        swapOutput: "USDC",
        swapEstimatedOut: "49800000",
        receivedAmount: "49750000",
        swapOutputDecimals: 6,
      }),
    ]
    await render()
    expect(text()).toContain("49.75 USDC arrived")
  })

  it("sends a top-up that needs attention to the activity", async () => {
    state.records = [record({ phase: "recoverable", swapOutput: "USDC" })]
    await render()
    expect(text()).toContain("Your last top-up needs attention")
    await click(row())
    expect(navigate).toHaveBeenCalledWith("/activity")
    expect(modal).not.toHaveBeenCalled()
  })

  it("keeps the reminder the user picks and says when it is due", async () => {
    await render()
    await click(container.querySelector('[aria-label="Top-up reminder"]')!)
    expect(text()).toContain("can't see your ether.fi Cash balance")
    const weekly = Array.from(container.querySelectorAll("label")).find(
      (l) => l.textContent === "Every week",
    )!
    await click(weekly.querySelector("input")!)
    expect(text()).not.toContain("can't see your ether.fi Cash balance")
    expect(container.querySelector("[data-due]")).toBeNull()
    await act(async () =>
      saveTopUpReminder({ every: "week", since: Date.now() - 8 * 24 * 60 * 60 * 1000 }),
    )
    expect(text()).toContain("Time to top up your card")
    expect(container.querySelector("[data-due]")).not.toBeNull()
  })
})
