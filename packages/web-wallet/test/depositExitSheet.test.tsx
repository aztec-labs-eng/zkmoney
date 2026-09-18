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
  PendingRegistrationStore,
  ScreeningProvider,
  type AddressScreener,
  type PendingRegistrationRecord,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { parseUnits, type Address, type Hex } from "viem"

const EXPLORER = "https://sepolia.etherscan.io"
const SWEEP_HASH = `0x${"5e".repeat(32)}` as Hex

const h = vi.hoisted(() => ({
  selfSweep: vi.fn(),
  manualRegistrationSweep: vi.fn(),
  reusePasskeyAccount: vi.fn(),
  showReportableError: vi.fn(),
  // Swapped per describe: undefined for the plain-deposit tests, truthy for the registration ones.
  wallet: { current: undefined as unknown },
}))

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({
    network: "mainnet",
    l1ChainId: 11155111,
    l1RpcUrl: "http://127.0.0.1:8545",
    l1Chain: { name: "Sepolia", blockExplorers: { default: { url: EXPLORER } } },
  }),
}))
vi.mock("../src/features/deposit/l1Wallet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/deposit/l1Wallet")>()),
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
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  useAztecContext: () => ({ obsidionWallet: h.wallet.current }),
}))
// The passkey helper drags the onboarding flow in; the registration tests only need its keys.
vi.mock("../src/features/onboarding/oxideOnboarding", () => ({
  reusePasskeyAccount: h.reusePasskeyAccount,
}))
// Keep registrationRecordForSipa/canManualRegistrationSweep real — the seeded pending store is
// what drives the routing under test; only the L1-touching sweep itself is stubbed.
vi.mock("../src/features/onboarding/registrationSweep", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/onboarding/registrationSweep")>()),
  manualRegistrationSweep: h.manualRegistrationSweep,
}))
vi.mock("../src/lib/analytics", () => ({
  fireEvent: vi.fn(),
  failureCode: () => "x",
  lapTimer: () => () => 0,
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: h.showReportableError }))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ probePhoneReach: async () => "unknown", useLaptopRoute: () => {} }),
}))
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
    testId,
    isDisabled,
    onClick,
  }: {
    title: string
    testId?: string
    isDisabled?: boolean
    onClick?: () => void
  }) => (
    <button data-testid={testId} disabled={isDisabled} onClick={onClick}>
      {title}
    </button>
  ),
  NumberedStepRow: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Spinner: () => null,
  TextField: () => null,
  TopNavIconButton: () => null,
}))

const { DepositExitModal, waitedLabel } = await import("../src/features/deposit/DepositExitModal")
const { getPendingStore } = await import("../src/features/onboarding/webRegistration")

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

const dai = (display: string) => parseUnits(display, 18).toString()
/** Funded and scanned: the sync stamped the sweep fee plus the portal's cut, and the cut itself. */
const stuckWithCut: SIPADepositRecord = { ...stuck, fee: dai("0.5"), fpcFundingCut: dai("0.25") }
const stuckWithoutCut: SIPADepositRecord = { ...stuck, fee: dai("0.25"), fpcFundingCut: "0" }
/** Funded in a 6-decimal stable the sweep swaps into DAI; the fee and cut are already DAI. */
const stuckSwapped = (tokenSymbol: string): SIPADepositRecord => ({
  ...stuck,
  tokenSymbol,
  tokenDecimals: 6,
  fee: dai("0.35"),
  fpcFundingCut: dai("0.1"),
})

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
  const render = async (screener: AddressScreener = passThroughScreener, record = stuck) => {
    await act(async () => {
      root.render(
        <ScreeningProvider screener={screener}>
          <DepositExitModal record={record} reason="stuck" canSweep onClose={vi.fn()} />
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

  it("returns to the form after wallet cancellation and allows retry", async () => {
    h.selfSweep.mockRejectedValueOnce({ code: 4001, message: "User rejected the request." })
    await act(async () => button("Sweep now")!.click())
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(button("Sweep now")!.disabled).toBe(false)
    expect(container.querySelector("a")).toBeNull()

    await act(async () => button("Sweep now")!.click())
    expect(h.selfSweep).toHaveBeenCalledTimes(2)
    expect(container.querySelector("a")?.getAttribute("href")).toBe(`${EXPLORER}/tx/${SWEEP_HASH}`)
  })

  it("shows the gross alone and claims only the gas while the fee is unknown", () => {
    expect(container.textContent).toContain("Amount18 DAI")
    expect(container.textContent).toContain("you pay only the gas")
    expect(container.textContent).not.toContain("Portal fee")
  })

  it("splits the sweep into credit, tip and portal fee, and says gas is extra, with a cut", async () => {
    await render(passThroughScreener, stuckWithCut)
    expect(container.textContent).toContain("Credited to balance17.5 DAI")
    expect(container.textContent).toContain("Tip returned0.25 DAI")
    expect(container.textContent).toContain("Portal fee0.25 DAI")
    expect(container.textContent).not.toContain("Amount18 DAI")
    expect(container.textContent).toContain("The portal fee still comes off the deposit")
    expect(container.textContent).toContain("you pay the Ethereum gas on top")
    expect(container.textContent).not.toContain("only the gas")

    await act(async () => button("Sweep now")!.click())
    expect(container.textContent).toContain("17.5 DAI is on its way into your private balance")
    expect(container.textContent).toContain("the 0.25 DAI tip returns to 0x0000…00aa")
    expect(container.textContent).not.toContain("18 DAI is on its way")
  })

  it.each(["USDC", "USDT"])(
    "prices a %s deposit's tip, cut and estimated credit in DAI, and never claims an exact credit",
    async (symbol) => {
      await render(passThroughScreener, stuckSwapped(symbol))
      expect(container.textContent).toContain(`Amount18 ${symbol}`)
      expect(container.textContent).toContain("Credited to balanceabout 17.65 DAI")
      expect(container.textContent).toContain("Tip returned0.25 DAI")
      expect(container.textContent).toContain("Portal fee0.1 DAI")
      expect(container.textContent).not.toContain(`17.65 ${symbol}`)
      expect(container.textContent).not.toContain(`0.25 ${symbol}`)
      expect(container.textContent).not.toContain(`0.1 ${symbol}`)

      await act(async () => button("Sweep now")!.click())
      expect(container.textContent).toContain(
        `18 ${symbol} is on its way into your private balance as DAI, less the deposit fee, and the 0.25 DAI tip returns to 0x0000…00aa`,
      )
      expect(container.textContent).not.toContain("17.65")
    },
  )

  it("keeps the gas-only claim and no portal row for a zero cut", async () => {
    await render(passThroughScreener, stuckWithoutCut)
    expect(container.textContent).toContain("Credited to balance17.75 DAI")
    expect(container.textContent).toContain("Tip returned0.25 DAI")
    expect(container.textContent).not.toContain("Portal fee")
    expect(container.textContent).toContain("you pay only the gas")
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

describe("DepositExitModal — registration-backed deposit", () => {
  let container: HTMLDivElement
  let root: Root

  const button = (title: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === title)

  const registration = (
    over: Partial<PendingRegistrationRecord> = {},
  ): Omit<PendingRegistrationRecord, "account"> => ({
    tag: "alice",
    nameHash: `0x${"77".repeat(32)}` as Hex,
    l2Address: stuck.recipientL2Address as Hex,
    l1ChainId: 11155111,
    sipaAddress: stuck.sipaAddress,
    depositToken: "0x00000000000000000000000000000000000000d4" as Hex,
    broadcast: true,
    phase: "awaiting_deposit",
    retries: 0,
    startTime: Date.now(),
    ...over,
  })

  const ACCOUNT = "0x00000000000000000000000000000000000000aa" as Address

  const render = async () => {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <ScreeningProvider screener={passThroughScreener}>
          <DepositExitModal record={stuck} reason="stuck" canSweep onClose={vi.fn()} />
        </ScreeningProvider>,
      )
    })
    await act(() => new Promise((r) => setTimeout(r, 1)))
  }

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
    h.wallet.current = {}
    h.reusePasskeyAccount.mockResolvedValue({ secretKey: "0x1" })
    h.manualRegistrationSweep.mockResolvedValue(SWEEP_HASH)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
    localStorage.clear()
    h.wallet.current = undefined
    vi.clearAllMocks()
  })

  it("routes the sweep through the registration path, never the plain one", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, registration())
    await render()
    expect(container.textContent).toContain("registers your name")
    await act(async () => button("Sweep now")!.click())
    expect(h.manualRegistrationSweep).toHaveBeenCalledOnce()
    expect(h.manualRegistrationSweep.mock.calls[0][0].sipaAddress).toBe(stuck.sipaAddress)
    expect(h.manualRegistrationSweep.mock.calls[0][1].keys).toEqual({ secretKey: "0x1" })
    expect(h.selfSweep).not.toHaveBeenCalled()
    expect(container.querySelector("a")?.getAttribute("href")).toBe(`${EXPLORER}/tx/${SWEEP_HASH}`)
  })

  const byTestId = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  const flush = () => act(() => new Promise((r) => setTimeout(r, 0)))
  type Gate = () => Promise<void>
  /** A recovery that waits at the gate the way the real one does. */
  const gatedRecovery = (then: () => unknown) =>
    h.reusePasskeyAccount.mockImplementation(
      async (_w: unknown, _a: unknown, _h: unknown, gate: Gate) => {
        await gate()
        return then()
      },
    )

  it("on a laptop the sweep holds at the phone steps until Continue", async () => {
    gatedRecovery(() => ({ secretKey: "0x1" }))
    await getPendingStore().upsert(ACCOUNT, {}, registration())
    await render()
    await act(async () => button("Sweep now")!.click())
    await flush()
    expect(byTestId("phone-steps")).not.toBeNull()
    expect(h.manualRegistrationSweep).not.toHaveBeenCalled()
    await act(async () => byTestId("phone-steps-continue")!.click())
    await flush()
    expect(h.manualRegistrationSweep).toHaveBeenCalledOnce()
    expect(byTestId("phone-steps")).toBeNull()
  })

  it("Cancel at the phone steps returns to the form with nothing reported", async () => {
    gatedRecovery(() => ({ secretKey: "0x1" }))
    await getPendingStore().upsert(ACCOUNT, {}, registration())
    await render()
    await act(async () => button("Sweep now")!.click())
    await flush()
    await act(async () => byTestId("phone-steps-cancel")!.click())
    await flush()
    expect(byTestId("phone-steps")).toBeNull()
    expect(button("Sweep now")).toBeTruthy()
    expect(h.manualRegistrationSweep).not.toHaveBeenCalled()
    expect(h.showReportableError).not.toHaveBeenCalled()
  })

  it("a policy refusal renders in place with a retry, never the report modal", async () => {
    const { PhoneRequiredError } = await import("@obsidion/passkey-web")
    gatedRecovery(() => {
      throw new PhoneRequiredError()
    })
    await getPendingStore().upsert(ACCOUNT, {}, registration())
    await render()
    await act(async () => button("Sweep now")!.click())
    await flush()
    await act(async () => byTestId("phone-steps-continue")!.click())
    await flush()
    expect(byTestId("deposit-refused")?.dataset.reason).toBe("PhoneRequiredError")
    expect(byTestId("deposit-retry")).not.toBeNull()
    expect(h.showReportableError).not.toHaveBeenCalled()
    expect(h.manualRegistrationSweep).not.toHaveBeenCalled()
  })

  it("a refusal another attempt cannot fix hides the sweep and offers no retry", async () => {
    const { RotatedCredentialError } = await import("@obsidion/passkey-web")
    gatedRecovery(() => {
      throw new RotatedCredentialError()
    })
    await getPendingStore().upsert(ACCOUNT, {}, registration())
    await render()
    await act(async () => button("Sweep now")!.click())
    await flush()
    await act(async () => byTestId("phone-steps-continue")!.click())
    await flush()
    expect(byTestId("deposit-refused")?.dataset.reason).toBe("RotatedCredentialError")
    expect(byTestId("deposit-retry")).toBeNull()
    expect(button("Sweep now")).toBeUndefined()
  })

  it("stops before the passkey when the registration settled while the sheet was open", async () => {
    await getPendingStore().upsert(ACCOUNT, {}, registration())
    await render()
    // The detection tick stamps the sweep after the sheet rendered its offer.
    await getPendingStore().upsert(ACCOUNT, { sweepTxHash: SWEEP_HASH })
    await act(async () => button("Sweep now")!.click())
    expect(h.reusePasskeyAccount).not.toHaveBeenCalled()
    expect(h.manualRegistrationSweep).not.toHaveBeenCalled()
    expect(h.selfSweep).not.toHaveBeenCalled()
    expect(h.showReportableError).toHaveBeenCalledOnce()
  })
})
