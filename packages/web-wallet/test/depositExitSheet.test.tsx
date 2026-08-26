/**
 * The deposit exit sheet a stuck deposit opens: it says how long the deposit has been waiting,
 * offers the sweep by name, and links the L1 transaction it ends on.
 */
import React, { act } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createRoot, type Root } from "react-dom/client"
import {
  formatTimeLabel,
  passThroughScreener,
  ScreeningProvider,
  type AddressScreener,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import type { Hex } from "viem"

const EXPLORER = "https://sepolia.etherscan.io"
const SWEEP_HASH = `0x${"5e".repeat(32)}` as Hex

const h = vi.hoisted(() => ({ selfSweep: vi.fn() }))

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    l1ChainId: 11155111,
    l1RpcUrl: "http://127.0.0.1:8545",
    l1Chain: { name: "Sepolia", blockExplorers: { default: { url: EXPLORER } } },
  }),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({
    account: "0x00000000000000000000000000000000000000aa",
    connecting: false,
    wrongChain: false,
    connect: vi.fn(),
    switchNetwork: vi.fn(),
  }),
}))
vi.mock("../src/features/deposit/sipaSweep", () => ({ selfSweep: h.selfSweep }))
vi.mock("../src/features/deposit/sipaRecovery", () => ({ recoverDeposit: vi.fn() }))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
// The DS drags in liquid-glass optics jsdom can't render; this test is about the sheet's content.
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: React.ReactNode }) => (
    <div>
      {label}
      <span>{value}</span>
    </div>
  ),
  DoubleCheckIcon: () => null,
  PrimaryGradientButton: ({
    title,
    isDisabled,
    onClick,
  }: {
    title: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  Spinner: () => null,
  TextField: () => null,
  TopNavIconButton: () => null,
}))

const { DepositExitModal, waitedLabel } = await import("../src/features/deposit/DepositExitModal")

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const STARTED_AT = Date.now() - (3 * 60 + 5) * 60_000

const stuck = {
  sipaAddress: "0x000000000000000000000000000000000000d0d0",
  recipientL2Address: `0x${"aa".repeat(32)}`,
  messageSecret: `0x${"01".repeat(32)}`,
  recipientHash: `0x${"02".repeat(32)}`,
  recoveryAddress: "0x000000000000000000000000000000000000b0b0",
  l1ChainId: 11155111,
  amount: "18",
  tokenSymbol: "DAI",
  phase: "sweeping",
  startTime: STARTED_AT,
} as SIPADepositRecord

describe("waitedLabel", () => {
  it("counts whole minutes, and hours once there are any", () => {
    expect(waitedLabel(0)).toBe("0m")
    expect(waitedLabel(90_000)).toBe("1m")
    expect(waitedLabel(59 * 60_000)).toBe("59m")
    expect(waitedLabel(60 * 60_000)).toBe("1h 00m")
    expect(waitedLabel((3 * 60 + 5) * 60_000)).toBe("3h 05m")
  })
})

describe("DepositExitModal — stuck deposit", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)

  // The second act flushes the screening hook's zero-delay debounce timer.
  const render = async (screener: AddressScreener = passThroughScreener) => {
    await act(async () => {
      root.render(
        <ScreeningProvider screener={screener}>
          <DepositExitModal record={stuck} reason="stuck" canSweep onClose={vi.fn()} />
        </ScreeningProvider>,
      )
    })
    await act(() => new Promise((r) => setTimeout(r, 1)))
  }

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    h.selfSweep.mockResolvedValue(SWEEP_HASH)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await render()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it("shows when the deposit started and how long it has waited", () => {
    expect(container.textContent).toContain("Started")
    expect(container.textContent).toContain(formatTimeLabel(STARTED_AT))
    expect(container.textContent).toContain("Waiting")
    expect(container.textContent).toContain("3h 05m")
  })

  it("sweeps from a button named for the row action that opened it", async () => {
    expect(button("Sweep now")).toBeTruthy()
    await act(async () => button("Sweep now")!.click())
    expect(h.selfSweep).toHaveBeenCalledOnce()
  })

  it("links the sweep transaction once it lands", async () => {
    await act(async () => button("Sweep now")!.click())
    expect(container.querySelector("a")?.getAttribute("href")).toBe(`${EXPLORER}/tx/${SWEEP_HASH}`)
  })

  it("disables both exits while the paid address is screened out", async () => {
    await render({
      screen: async () => ({
        compliant: false,
        reason: { code: "blocked", message: "Address blocked" },
      }),
    })
    expect(container.textContent).toContain("Address blocked")
    expect(button("Sweep now")!.disabled).toBe(true)
    expect(button("Recover to an Ethereum address")!.disabled).toBe(true)
  })
})
