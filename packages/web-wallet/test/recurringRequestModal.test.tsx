import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { PaymentRequest, RecurringRequest } from "@obsidion/front-core"

const { answerSeriesById, announceSeriesById, periodEthereumLink, navigate } = vi.hoisted(() => ({
  answerSeriesById: vi.fn(),
  announceSeriesById: vi.fn(),
  periodEthereumLink: vi.fn(),
  navigate: vi.fn(),
}))

vi.mock("../src/features/requests/recurring/recurringRequestActions", () => ({
  answerSeriesById,
  announceSeriesById,
}))
vi.mock("../src/features/requests/recurring/periodLink", () => ({ periodEthereumLink }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/features/actionGate", () => ({
  useActionGuard: () => (_: string, run: () => void) => run(),
}))
vi.mock("../src/ui/usePhoneLayout", () => ({ usePhoneLayout: () => false }))
vi.mock("../src/ui/hooks", () => ({
  useLinkSharing: () => ({ copied: false, copy: vi.fn(), share: vi.fn() }),
}))
vi.mock("react-router-dom", () => ({ useNavigate: () => navigate }))
vi.mock("../src/ui/Modal", () => ({
  Modal: ({ children }: { children?: React.ReactNode }) => <div role="dialog">{children}</div>,
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAssetContext: () => ({ tokenService: { tokenAddress: { toString: () => "0xtoken" } } }),
  useAztecContext: () => ({ obsidionWallet: {} }),
  useContractServiceContext: () => ({ contractService: {} }),
}))
vi.mock("@obsidion/web-ds", () => ({
  PrimaryGradientButton: ({
    title,
    onClick,
    isDisabled,
  }: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      {label}: {value}
    </div>
  ),
  GradientInitialAvatar: () => null,
  GradientText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  StatusBadge: ({ label }: { label: string }) => <span>{label}</span>,
}))

const { recurringPeriodRow } = await import("@obsidion/front-core")
const { RecurringRequestModal } = await import(
  "../src/features/requests/recurring/RecurringRequestModal"
)

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const START = Date.now() - 1000

function series(overrides: Partial<RecurringRequest> = {}): RecurringRequest {
  return {
    id: "0x" + "0a".repeat(31),
    direction: "incoming",
    contactTag: "alice",
    amount: 1500,
    asset: "DAI",
    amountAtomic: "1500",
    tokenDecimals: 0,
    interval: { unit: "month", every: 1 },
    startAt: START,
    status: "pending",
    createdAt: START,
    ...overrides,
  }
}

describe("RecurringRequestModal", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  const button = (text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent === text)!
  const click = async (text: string) => {
    await act(async () => button(text).dispatchEvent(new MouseEvent("click", { bubbles: true })))
  }
  const show = async (s: RecurringRequest, periods: PaymentRequest[] = []) => {
    await act(async () =>
      root.render(<RecurringRequestModal series={s} periods={periods} onClose={vi.fn()} />),
    )
  }

  it("asks the payer to subscribe and says nothing is taken automatically", async () => {
    answerSeriesById.mockResolvedValue(true)
    await show(series())
    expect(container.textContent).toContain("Nothing is taken from your balance automatically")
    expect(button("Decline")).toBeDefined()
    await click("Subscribe")
    expect(answerSeriesById).toHaveBeenCalledWith(series().id, "subscribed")
  })

  it("pays an unpaid period through the send flow with its request id", async () => {
    const s = series({ status: "active", subscribedAt: START })
    const row = recurringPeriodRow(s, 0)
    await show(s, [row])
    await click("Pay")
    expect(navigate).toHaveBeenCalledWith("/contacts/alice/send", {
      state: { request: { id: row.id, tag: "alice", amount: 1500, note: undefined } },
    })
  })

  it("shares a period's link with the public-on-Ethereum warning", async () => {
    const s = series({ direction: "outgoing", contactTag: "bob" })
    const row = recurringPeriodRow(s, 0)
    periodEthereumLink.mockResolvedValue("https://zk.money/pay/alice#x")
    await show(s, [row])
    await click("Stop requests")
    expect(answerSeriesById).toHaveBeenCalledWith(s.id, "cancelled")
    await click("Share link")
    expect(periodEthereumLink).toHaveBeenCalledWith(row.id, {}, {})
    expect(container.textContent).toContain("A payment from Ethereum is public on Ethereum")
  })
})
