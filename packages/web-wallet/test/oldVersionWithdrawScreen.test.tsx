import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  zk: undefined as { fee: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> } | undefined,
  source: { source: { portal: "0xold" }, savings: false, open: async () => ({}) },
}))
vi.mock("@obsidion/web-ds", () => ({
  ConfirmationSheetDetailRow: ({ label, value }: { label: string; value: string }) => (
    <p>
      {label}: {value}
    </p>
  ),
  DoubleCheckIcon: () => null,
  GradientText: ({ children }: { children: React.ReactNode }) => <h1>{children}</h1>,
  Icon: () => null,
  Spinner: () => null,
  PrimaryGradientButton: (p: { title: string; isDisabled?: boolean; onClick: () => void }) => (
    <button disabled={p.isDisabled} onClick={p.onClick}>
      {p.title}
    </button>
  ),
  TextField: (p: { label: string; value: string; onChange: (v: string) => void }) => (
    <input aria-label={p.label} value={p.value} onChange={(e) => p.onChange(e.target.value)} />
  ),
}))
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }))
vi.mock("@obsidion/front-core", () => ({
  savingsValue: (shares: bigint) => shares,
  useSavingsPosition: () => ({}),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ l1ChainId: 1, l1Chain: { name: "Ethereum" } }),
}))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("../src/ui/screening", () => ({
  useScreenedAddress: () => ({ cleared: true }),
  ScreeningNotice: () => null,
}))
vi.mock("../src/ui/detailRows", () => ({ HashRow: () => null, l1TxUrl: () => undefined }))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({}),
  isWalletRejection: () => false,
}))
vi.mock("../src/features/deposit/sipaRecovery", () => ({}))
vi.mock("../src/features/withdraw/ExitWalletRow", () => ({ ExitWalletRow: () => null }))
vi.mock("../src/features/migration/oldVersionWithdraw", () => ({
  noteOldVersionWithdrawn: vi.fn(),
  openOldVersionExit: async () => ({ runtime: {}, symbol: "DAI" }),
  skipUnrefundableSource: vi.fn(),
  useWithdrawableSources: () => [m.source],
}))
vi.mock("../src/features/operations/operations", () => ({
  isFlowCancelled: () => false,
  runOperation: (_op: unknown, fn: () => Promise<unknown>) => fn(),
}))
vi.mock("../src/features/withdraw/frozenExitRun", () => ({
  frozenExitSummary: async () => ({ refundable: 10n * 10n ** 18n, links: 0n, waiting: 0n }),
  runFrozenExit: vi.fn(),
}))
vi.mock("../src/features/withdraw/zkMoneyExit", () => ({ zkMoneyExit: () => m.zk }))

const { OldVersionWithdrawScreen } = await import(
  "../src/features/withdraw/OldVersionWithdrawScreen"
)

const ADDRESS = `0x${"12".repeat(20)}`
let root: Root
let host: HTMLDivElement

const radio = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((b) =>
    b.textContent?.includes(name),
  )!
const button = (title: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === title)!

async function render() {
  await act(async () => root.render(<OldVersionWithdrawScreen />))
}

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe("withdrawing an old version's funds", () => {
  it("pays from zk.money by default, to the address the user checked last", async () => {
    let finish!: (result: { sent: bigint; left: bigint }) => void
    m.zk = {
      fee: vi.fn(async () => 35n * 10n ** 16n),
      run: vi.fn(
        (_sources, _to, onStage: (stage: string) => void) =>
          new Promise((resolve) => {
            onStage("sending")
            finish = resolve
          }),
      ),
    }
    await render()
    expect(radio("Pay from zk.money").getAttribute("aria-checked")).toBe("true")
    expect(host.textContent).toContain("You receive: $9.65")

    const type = (value: string) =>
      act(async () => {
        const input = host.querySelector<HTMLInputElement>("input[aria-label='Ethereum address']")!
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          value,
        )
        input.dispatchEvent(new Event("input", { bubbles: true }))
      })
    const tick = () =>
      act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click())
    await type(`0x${"34".repeat(20)}`)
    expect(button("Confirm withdrawal").disabled).toBe(true)
    await tick()
    // A changed address needs a fresh check.
    await type(ADDRESS)
    expect(button("Confirm withdrawal").disabled).toBe(true)
    await tick()
    await act(async () => button("Confirm withdrawal").click())

    expect(m.zk.run).toHaveBeenCalledWith([m.source], ADDRESS, expect.any(Function))
    expect(host.textContent).toContain("Sending your funds")
    await act(async () => finish({ sent: 10n * 10n ** 18n, left: 0n }))
    expect(host.textContent).toContain("Funds sent to")
  })

  it("offers to read the fee again when its quote fails", async () => {
    m.zk = {
      fee: vi
        .fn()
        .mockRejectedValueOnce(new Error("rpc down"))
        .mockResolvedValue(35n * 10n ** 16n),
      run: vi.fn(),
    }
    await render()
    await act(async () => button("Try again").click())
    expect(m.zk.fee).toHaveBeenCalledTimes(2)
    expect(button("Confirm withdrawal")).toBeDefined()
  })

  it("keeps paying from zk.money closed until the upgrade opens it", async () => {
    m.zk = undefined
    await render()
    expect(radio("Pay from zk.money").disabled).toBe(true)
    expect(radio("Pay from zk.money").textContent).toContain("Available after the upgrade")
    expect(radio("Pay from your wallet").getAttribute("aria-checked")).toBe("true")
  })
})
