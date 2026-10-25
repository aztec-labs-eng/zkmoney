import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({
  zk: undefined as { fee: ReturnType<typeof vi.fn>; run: ReturnType<typeof vi.fn> } | undefined,
  source: { source: { portal: "0xold" }, savings: false, open: async () => ({}) },
  extra: [] as unknown[],
}))
vi.mock("@obsidion/web-ds", () => ({
  GradientInitialAvatar: () => null,
  Icon: () => null,
  PrimaryGradientButton: (p: { title: string; isDisabled?: boolean; onClick: () => void }) => (
    <button disabled={p.isDisabled} onClick={p.onClick}>
      {p.title}
    </button>
  ),
  TextField: () => null,
}))
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }))
vi.mock("wagmi", () => ({
  useConnect: () => ({ connectAsync: vi.fn(), isPending: false }),
  useConnectors: () => [],
}))
vi.mock("@obsidion/front-core", () => ({
  savingsValue: (shares: bigint) => shares,
  useSavingsPosition: () => ({}),
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ l1ChainId: 1, l1Chain: { name: "Ethereum" } }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ withdrawalSubsidy: "0xsubsidy" }),
  l1PublicClient: () => ({}),
}))
vi.mock("@obsidion/sdk", () => ({
  planFrozenSelfRefunds: () => [{ kind: "note" }],
  estimateFrozenSelfRefundCost: async () => ({ usd: 165n * 10n ** 16n }),
}))
vi.mock("../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("../src/platform/desktopBridge", () => ({ isDesktopL1SubmitActive: () => false }))
vi.mock("../src/ui/BrandLockup", () => ({ BrandLockup: () => null }))
vi.mock("../src/ui/screening", () => ({
  useScreenedAddress: () => ({ cleared: true }),
  ScreeningNotice: () => null,
}))
vi.mock("../src/ui/detailRows", () => ({ HashRow: () => null, l1TxUrl: () => undefined }))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "brave-otter-42" }),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({}),
  isWalletRejection: () => false,
}))
vi.mock("../src/features/deposit/sipaRecovery", () => ({}))
vi.mock("../src/features/migration/migrationDialog", () => ({ openMigrationDialog: vi.fn() }))
vi.mock("../src/features/migration/oldVersionWithdraw", () => ({
  noteOldVersionWithdrawn: vi.fn(),
  openOldVersionExit: async (ws: { savings: boolean; source: { portal: string } }) => {
    if (ws.source.portal === "0xdown") throw new Error("savings node down")
    return { runtime: { candidates: async () => ({}) }, symbol: "DAI" }
  },
  skipUnrefundableSource: vi.fn(),
  useWithdrawableSources: () => [m.source, ...m.extra],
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
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === title)!
const press = (title: string) => act(async () => button(title).click())

async function render() {
  await act(async () => root.render(<OldVersionWithdrawScreen />))
}

const type = (value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>("#ww-wf-address")!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const tick = () =>
  act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click())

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
  it("withdraws to Ethereum by default, to the address the user checked last", async () => {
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
    expect(radio("Withdraw to Ethereum").getAttribute("aria-checked")).toBe("true")
    expect(radio("Withdraw to Ethereum").textContent).toContain("Fee ~$0.35")
    await press("Continue")

    await type(`0x${"34".repeat(20)}`)
    expect(button("Continue").disabled).toBe(true)
    await tick()
    // A changed address needs a fresh check.
    await type(ADDRESS)
    expect(button("Continue").disabled).toBe(true)
    await tick()
    await press("Continue")

    expect(host.textContent).toContain("You receive$9.65")
    await press("Withdraw")
    expect(host.textContent).toContain("Confirm with your passkey")
    await press("Use passkey")

    expect(m.zk.run).toHaveBeenCalledWith([m.source], ADDRESS, expect.any(Function))
    expect(host.textContent).toContain("Sending your funds")
    await act(async () => finish({ sent: 965n * 10n ** 16n, left: 0n }))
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
    expect(radio("Withdraw to Ethereum").textContent).toContain("Couldn't read the fee")
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    await press("Try again")
    expect(m.zk.fee).toHaveBeenCalledTimes(2)
    expect(button("Withdraw").disabled).toBe(false)
  })

  it("asks for another scan before it withdraws while Savings is unread", async () => {
    m.zk = { fee: vi.fn(async () => 35n * 10n ** 16n), run: vi.fn() }
    m.extra = [{ source: { portal: "0xdown" }, savings: true, open: async () => ({}) }]
    await render()
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    expect(button("Try again")).toBeDefined()
    expect(button("Withdraw")).toBeUndefined()
    m.extra = []
  })

  it("shows no gas figure when a source can't be read", async () => {
    m.zk = undefined
    m.extra = [{ source: { portal: "0xdown" }, savings: true, open: async () => ({}) }]
    await render()
    expect(radio("Withdraw with my own wallet").textContent).not.toContain("Gas ~")
    m.extra = []
  })

  it("keeps Withdraw to Ethereum closed until the upgrade opens it", async () => {
    m.zk = undefined
    await render()
    expect(radio("Withdraw to Ethereum").disabled).toBe(true)
    expect(radio("Withdraw to Ethereum").textContent).toContain("Available after the upgrade")
    expect(radio("Withdraw with my own wallet").getAttribute("aria-checked")).toBe("true")
    expect(radio("Withdraw with my own wallet").textContent).toContain("Gas ~$1.65 in ETH")
    await press("Continue")
    expect(host.textContent).toContain("Connect your wallet")
  })
})
