import { createPace } from "@obsidion/core/cadence"
import { act } from "react"
import type { Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { memoryStore } from "@obsidion/front-core"
import { setIdentity } from "../../../support/identity"
import { closeTestSession, pageRoot } from "../../../support/page"

const m = vi.hoisted(() => ({
  zk: { quote: vi.fn(), run: vi.fn() },
  source: { source: { portal: "0xold" }, savings: false, open: async () => ({}) },
  extra: [] as unknown[],
  l1: { connect: vi.fn() },
  networkReady: true,
  /** What each old version holds, in one note. */
  refundable: 10n * 10n ** 18n,
  /** The own wallet route's run. */
  refund: vi.fn(),
  desktop: false,
}))
vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  GradientText: (p: { children: React.ReactNode }) => <h2>{p.children}</h2>,
  Icon: () => null,
  TopNavIconButton: () => null,
  ProgressSpinner: () => null,
  GradientSpinner: () => null,
  PrimaryGradientButton: (p: { title: string; isDisabled?: boolean; onClick: () => void }) => (
    <button disabled={p.isDisabled} onClick={p.onClick}>
      {p.title}
    </button>
  ),
  TextField: (p: { value: string; onChange: (value: string) => void }) => (
    <input value={p.value} onChange={(e) => p.onChange(e.target.value)} />
  ),
}))
vi.mock("react-router-dom", () => ({ useNavigate: () => vi.fn() }))
vi.mock("../../../../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({}),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  estimateFrozenSelfRefundCost: async () => 165n * 10n ** 16n,
}))
vi.mock("../../../../src/platform/desktopBridge", () => ({
  isDesktopL1SubmitActive: () => m.desktop,
}))
vi.mock("../../../../src/ui/parts/BrandLockup", () => ({ BrandLockup: () => null }))
vi.mock("../../../../src/ui/parts/screening", () => ({
  useScreenedAddress: () => ({ cleared: true }),
  ScreeningNotice: () => null,
}))
vi.mock("../../../../src/ui/parts/detailRows", () => ({
  HashRow: () => null,
  useL1Links: () => ({}),
}))
vi.mock("../../../../src/session/useL1Wallet", () => ({
  useL1Wallet: () => m.l1,
  isWalletRejection: () => false,
}))
vi.mock("../../../../../wallet-features/src/flows/deposit/strandedToken", () => ({}))
vi.mock("@obsidion/wallet-features/flows/identity/logout", () => ({ logout: vi.fn() })) // debt-check-ignore: the base mocked web's features/identity/logout.ts, now in wallet-features
vi.mock(
  "../../../../../wallet-features/src/flows/migration/oldVersionWithdraw",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@obsidion/wallet-features/flows/migration/oldVersionWithdraw")
    >()),
    openOldVersionExit: async (
      _: unknown,
      ws: { savings: boolean; source: { portal: string } },
    ) => {
      if (ws.source.portal === "0xdown") throw new Error("savings node down")
      const candidates = async () => ({
        candidates: [{ id: "0x01", kind: "note", amount: m.refundable.toString() }],
        maxNotesPerBatch: 10,
        maxBatchAmount: 10n ** 24n,
      })
      return {
        runtime: { candidates },
        lock: (run: () => Promise<unknown>) => run(),
        symbol: ws.savings ? "sUSDS" : "DAI",
      }
    },
  }),
)
vi.mock(
  "../../../../../wallet-features/src/flows/withdraw/frozenExitRun",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@obsidion/wallet-features/flows/withdraw/frozenExitRun")
    >()),
    runFrozenExit: () => m.refund(),
  }),
)
vi.mock("../../../../../wallet-features/src/flows/withdraw/zkMoneyExit", () => ({
  zkMoneyExit: () => m.zk,
}))

const { reviewCopy, withdrawChoiceCopy, withdrawDoneCopy, withdrawingCopy } = await import(
  "@obsidion/wallet-features/cutover/cutoverCopy"
)
const { MINIMUM_RELAYED_REFUND } = await import("@obsidion/sdk")
const { setSourceRefundable, setWithdrawableSources, withdrawableSources } = await import(
  "@obsidion/wallet-features/flows/migration/oldVersionWithdraw"
)
const { shortL1Addr } = await import("../../../../src/ui/parts/format")
const { OldVersionWithdrawScreen } = await import(
  "../../../../src/ui/withdraw/OldVersionWithdrawScreen/OldVersionWithdrawScreen"
)

const ADDRESS = `0x${"12".repeat(20)}`
const QUOTE = { moving: { main: 10n * 10n ** 18n, savings: 0n } }
/** All of {@link QUOTE}, as the screen writes it. */
const QUOTED = "10 DAI"
let root: Root
let host: HTMLDivElement

const radio = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("[role=radio]")].find((b) =>
    b.textContent?.includes(name),
  )!
/** The last match: a sheet's button over its page's. */
const button = (title: string) =>
  [...document.querySelectorAll("button")].reverse().find((b) => b.textContent?.trim() === title)!
const text = () => document.body.textContent
const received = () =>
  [...document.querySelectorAll(".ww-cutover__row")]
    .find((row) => row.firstElementChild?.textContent === reviewCopy.receive)!
    .querySelector(".ww-cutover__row-value")!
const press = (title: string) => act(async () => button(title).click())
/** The old versions that take over Withdraw. */
const offered = () => withdrawableSources.get().map(({ source }) => source.portal)

async function render() {
  setWithdrawableSources([m.source, ...m.extra] as never)
  await act(async () => root.render(<OldVersionWithdrawScreen pace={createPace()} />))
}

const type = (value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>(".ww-cutover__field input")!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const tick = () =>
  act(async () => document.querySelector<HTMLInputElement>("input[type=checkbox]")!.click())

beforeEach(() => {
  host = document.createElement("div")
  document.body.append(host)
  root = pageRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  // After the unmount: a mounted screen reads the session as it renders.
  closeTestSession()
  m.refundable = 10n * 10n ** 18n
  m.desktop = false
  setSourceRefundable("0xold", true)
})

const { openTestSession } = await import("../../../support/session")
let session: ReturnType<typeof openTestSession>
// The account's lines: the listed holdings only.
beforeEach(async () => {
  session = openTestSession({
    // Built, so the screen reads whether the network has proven a checkpoint.
    wallet: {},
    savingsLine: memoryStore({
      lines: [
        { line: { held: { underlying: "0xOther" } }, price: { sharePrice: 3n * 10n ** 18n } },
        { line: { held: { underlying: "0xShares" } }, price: { sharePrice: 105n * 10n ** 16n } },
      ],
      hydrated: true,
    }).readonly,
  })
  // Every holding the deployment prices: the listed ones, and one the profile no longer lists.
  const priced = [
    ["0xOther", 3n * 10n ** 18n],
    ["0xShares", 105n * 10n ** 16n],
    ["0xDelisted", 2n * 10n ** 18n],
  ] as const
  const value = priced.map(([underlying, sharePrice]) => ({
    holding: { held: { underlying } },
    sharePrice,
  }))
  const savingsPrices = memoryStore({ status: "ready", refreshing: false, value }).readonly
  // Read at each render, so a test sets whether the network has proven a checkpoint.
  const networkReady = {
    get: () => ({ status: "ready" as const, refreshing: false, value: m.networkReady }),
    subscribe: () => () => {},
  }
  const page = {
    ...session.page,
    chain: { ...session.page.chain, savingsPrices },
    ethUsd: { read: async () => 2000n * 10n ** 8n },
    networkReady,
  }
  Object.defineProperty(session, "page", { configurable: true, value: page })
  await setIdentity({ handle: "brave-otter-42" })
})

describe("withdrawing an old version's funds", () => {
  it("withdraws privately by default, to the address the user checked last", async () => {
    let finish!: (result: { sent: bigint; left: bigint }) => void
    m.zk = {
      quote: vi.fn(async () => QUOTE),
      run: vi.fn(
        (_sources, _to, onStage: (stage: string) => void) =>
          new Promise((resolve) => {
            onStage("sending")
            finish = resolve
          }),
      ),
    }
    await render()
    expect(radio("Privately").getAttribute("aria-checked")).toBe("true")
    // The route takes nothing from the amount.
    expect(radio("Privately").textContent).toContain(QUOTED)
    await press("Continue")

    await type(`0x${"34".repeat(20)}`)
    expect(button("Continue").disabled).toBe(true)
    await tick()
    // A changed address needs a fresh check.
    await type(ADDRESS)
    expect(button("Continue").disabled).toBe(true)
    await tick()
    await press("Continue")

    expect(received().textContent).toBe(QUOTED)
    await press("Confirm with passkey")
    expect(m.zk.run).toHaveBeenCalledWith(
      [m.source],
      ADDRESS,
      expect.any(Function),
      expect.any(Function),
    )
    expect(text()).toContain(withdrawingCopy.onItsWay(shortL1Addr(ADDRESS)))
    await act(async () => finish({ sent: 10n * 10n ** 18n, left: 0n }))
    expect(text()).toContain(withdrawDoneCopy.title)
    expect(text()).toContain("$10.00")
  })

  it("offers to read the fee again when its quote fails", async () => {
    m.zk = {
      quote: vi.fn().mockRejectedValueOnce(new Error("rpc down")).mockResolvedValue(QUOTE),
      run: vi.fn(),
    }
    await render()
    expect(radio("Privately").textContent).toContain(withdrawChoiceCopy.zkMoney.feeFailed)
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    await press("Try again")
    expect(m.zk.quote).toHaveBeenCalledTimes(2)
    expect(button("Confirm with passkey").disabled).toBe(false)
  })

  it("asks for another scan before it withdraws while Savings is unread", async () => {
    m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
    m.extra = [
      {
        source: { portal: "0xdown", underlying: "0xshares" },
        savings: true,
        open: async () => ({}),
      },
    ]
    await render()
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    expect(button("Try again")).toBeDefined()
    expect(button("Confirm with passkey")).toBeUndefined()
    m.extra = []
  })

  it("keeps the private route open, with nothing to confirm, while every refund is on its way", async () => {
    m.zk = { quote: vi.fn(async () => ({ moving: { main: 0n, savings: 0n } })), run: vi.fn() }
    await render()
    expect(radio("Privately").disabled).toBe(false)
    expect(radio("Privately").getAttribute("aria-checked")).toBe("true")
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    expect(button("Confirm with passkey").disabled).toBe(true)
  })

  it.each([
    [MINIMUM_RELAYED_REFUND, ["0xold"]],
    [MINIMUM_RELAYED_REFUND - 1n, []],
  ])(
    "takes over Withdraw for %i base units only when a relay moves them",
    async (held, sources) => {
      m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
      m.refundable = held
      await render()
      expect(offered()).toEqual(sources)
    },
  )

  it.each(["Privately", "Publicly"])(
    "keeps its screen once a run (%s) stops with too little left, until the user leaves",
    async (route) => {
      const stop = async () => {
        m.refundable = MINIMUM_RELAYED_REFUND - 1n
        throw new Error("stopped")
      }
      m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn(stop) }
      m.refund = vi.fn(stop)
      m.desktop = true
      await render()
      await act(async () => radio(route).click())
      await press("Continue")
      await type(ADDRESS)
      await tick()
      await press("Continue")
      await press("Confirm with passkey")
      expect((route === "Privately" ? m.zk.run : m.refund).mock.calls).toHaveLength(1)
      expect(offered()).toEqual(["0xold"])
      // The migration check, which the run started, publishes that nothing is left to offer.
      act(() => setWithdrawableSources([]))
      expect(offered()).toEqual(["0xold"])

      act(() => root.unmount())
      expect(offered()).toEqual([])
    },
  )

  it.each([
    [10n ** 16n, true],
    [10n ** 16n - 1n, false],
  ])("names %i base units left behind only from a cent up", async (left, named) => {
    m.zk = {
      quote: vi.fn(async () => QUOTE),
      run: vi.fn(async () => ({ sent: 10n * 10n ** 18n, left })),
    }
    await render()
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    await press("Confirm with passkey")
    expect(text()).toContain(withdrawDoneCopy.title)
    expect(text()?.includes(withdrawDoneCopy.left("$0.01"))).toBe(named)
    expect(text()).not.toContain(withdrawDoneCopy.left("$0.00"))
  })

  it("names the receiving account in the wallet review, and offers another wallet", async () => {
    m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
    m.l1 = { connect: vi.fn(), account: ADDRESS, walletName: "Rainbow", wrongChain: false } as never
    await render()
    await act(async () => radio("Publicly").click())
    await press("Continue")
    expect(text()).toContain(ADDRESS)
    await press("Use another wallet")
    expect(m.l1.connect).toHaveBeenCalledOnce()
    m.l1 = { connect: vi.fn() }
  })

  it("waits on the private route until the network proves a checkpoint", async () => {
    m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
    m.networkReady = false
    await render()
    expect(radio("Privately").disabled).toBe(true)
    expect(radio("Privately").textContent).toContain(withdrawChoiceCopy.zkMoney.waiting)
    expect(radio("Publicly").getAttribute("aria-checked")).toBe("true")
    expect(button("Upgrade now instead").disabled).toBe(true)
    m.networkReady = true
  })

  it("shows no gas figure when a source can't be read", async () => {
    m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
    m.extra = [
      {
        source: { portal: "0xdown", underlying: "0xshares" },
        savings: true,
        open: async () => ({}),
      },
    ]
    await render()
    expect(radio("Publicly").textContent).not.toContain("~$")
    m.extra = []
  })

  const SAVINGS = {
    source: { portal: "0xsavings", underlying: "0xshares" },
    savings: true,
    open: async () => ({}),
  }
  const BOTH = { moving: { main: 10n * 10n ** 18n, savings: 10n * 10n ** 18n } }
  const PART_CENT = { moving: { main: 10006n * 10n ** 15n, savings: 0n } }
  it.each([
    ["Privately", "Main", [], QUOTE, "10 DAI"],
    ["Privately", "Main and Savings", [SAVINGS], BOTH, "10 DAI + 10 sUSDS"],
    ["Privately", "part of a cent", [], PART_CENT, "10 DAI"],
    ["Publicly", "Main", [], QUOTE, "10 DAI"],
    ["Publicly", "Main and Savings", [SAVINGS], QUOTE, "10 DAI + 10 sUSDS"],
  ])(
    "names each token received in the %s review of %s",
    async (route, _, extra, quote, receive) => {
      m.zk = { quote: vi.fn(async () => quote), run: vi.fn() }
      m.extra = extra
      m.l1 = {
        connect: vi.fn(),
        account: ADDRESS,
        walletName: "Rainbow",
        wrongChain: false,
      } as never
      await render()
      expect(radio(route).textContent).toContain(receive)
      await act(async () => radio(route).click())
      await press("Continue")
      if (route === "Privately") {
        await type(ADDRESS)
        await tick()
        await press("Continue")
      }
      expect(received().textContent).toBe(receive)
      m.extra = []
      m.l1 = { connect: vi.fn() }
    },
  )

  it("prices shares the old version holds in a vault the profile no longer lists", async () => {
    m.zk = { quote: vi.fn(async () => BOTH), run: vi.fn() }
    m.extra = [{ ...SAVINGS, source: { portal: "0xsavings", underlying: "0xdelisted" } }]
    await render()
    await press("Continue")
    await type(ADDRESS)
    await tick()
    await press("Continue")
    expect(button("Confirm with passkey").disabled).toBe(false)
    m.extra = []
  })

  it("names the token in the banner when the gas is more than the balance", async () => {
    m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
    m.refundable = 10n ** 18n
    m.l1 = { connect: vi.fn(), account: ADDRESS, walletName: "Rainbow", wrongChain: false } as never
    await render()
    await act(async () => radio("Publicly").click())
    await press("Continue")
    expect(text()).toContain(reviewCopy.lowBanner.body("~$1.65", "1 DAI"))
    m.l1 = { connect: vi.fn() }
  })

  it("offers the own wallet route with its gas estimate, and connects a wallet", async () => {
    m.zk = { quote: vi.fn(async () => QUOTE), run: vi.fn() }
    m.l1 = { connect: vi.fn() }
    await render()
    expect(radio("Publicly").textContent).toContain("~$1.65")
    await act(async () => radio("Publicly").click())
    await press("Continue")
    expect(m.l1.connect).toHaveBeenCalledOnce()
  })
})
