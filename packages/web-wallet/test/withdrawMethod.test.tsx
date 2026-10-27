import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { Network } from "@obsidion/core/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({
  network: "sandbox" as string,
  tuple: undefined as (() => Promise<object>) | undefined,
}))
/** Every contract a fresh-address quote or burn reads. */
const STACK = {
  swapEscrowFactoryV2: "0x11",
  operationExecutor: "0x12",
  accountFactory: "0x13",
  l2Broadcaster: "0x14",
  plainWithdrawalExecutor: "0x15",
}

const fireEvent = vi.hoisted(() => vi.fn())
vi.mock("../src/lib/analytics", () => ({ fireEvent }))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: env.network, l1ChainId: 1 }),
}))
// No WagmiProvider in the test tree; bridging out is offered only with a profile bridge.
vi.mock("../src/features/deposit/l1Wallet", () => ({
  useL1Wallet: () => ({ account: null, pickerOpen: false, connect: vi.fn() }),
}))
const RAINBOW = "0x5c1A4e9D8b2F71c0a6E3d5B9f8C2e4A7d1b37e02"
const saved = vi.hoisted(() => ({ wallets: [] as object[] }))
vi.mock("../src/features/withdraw/WithdrawScreen", () => ({
  useSavedL1Wallets: () => saved.wallets,
}))
vi.mock("../src/features/withdraw/useWalletPrivacy", () => ({
  useWalletPrivacy: () =>
    new Map([
      [
        RAINBOW.toLowerCase(),
        {
          ring: { linked: "weak", activity: "weak", identity: "clear" },
          level: "Partly private",
          used: "Withdrew here 2×",
          transactions: "Yes",
          named: "No",
        },
      ],
    ]),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: () => env.tuple?.() ?? new Promise(() => {}),
}))

const { WithdrawMethodScreen } = await import("../src/features/withdraw/WithdrawMethodScreen")

const Probe = () => {
  const { pathname, state } = useLocation()
  return (
    <output data-location data-state={JSON.stringify(state)}>
      {pathname}
    </output>
  )
}

describe("WithdrawMethodScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const options = () =>
    Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        "[data-testid='withdraw-fresh'], [data-testid='withdraw-new-address'], .ww-deposit__connect",
      ),
    )
  const titles = () => options().map((o) => o.querySelector("b")!.textContent)
  const location = () => container.querySelector("[data-location]")?.textContent
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const render = (path = "/withdraw") =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Probe />
          <Routes>
            <Route path="/withdraw" element={<WithdrawMethodScreen />}>
              <Route path="existing" element={<p data-sheet />} />
            </Route>
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    env.network = Network.SANDBOX
    env.tuple = () => Promise.resolve(STACK)
    saved.wallets = []
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers every method, the fresh address as the page's banner, with the how-to when the manifest names the stack", async () => {
    await render()
    expect(titles()).toEqual([
      "Withdraw to a fresh address",
      "Withdraw to a new address",
      "Withdraw to ether.fi",
    ])
    expect(options()[0]!.classList.contains("ww-method-banner")).toBe(true)
    expect(options()[2]!.textContent).toContain("USDC or USDT on Ethereum only")

    expect(text()).not.toContain("Open MetaMask")
    await click(button("Need a fresh address? See how to create one."))
    expect(text()).toContain("Open MetaMask and click the account name at the top.")
    await click(button("Coinbase"))
    expect(text()).toContain("Open Coinbase Wallet and tap the account name at the top.")
    expect(text()).not.toContain("Open MetaMask")
  })

  it("rates each saved wallet and goes straight on with the one picked", async () => {
    saved.wallets = [{ address: RAINBOW, name: "Rainbow", entry: {} }]
    await render()
    expect(container.querySelector(".ww-privacy")!.textContent).toContain("Partly private")
    expect(text()).toContain("Withdrew here 2×")
    await click(container.querySelector(".zkm-contact-row")!)
    expect(location()).toBe("/withdraw/existing")
    expect(
      JSON.parse(container.querySelector("[data-location]")!.getAttribute("data-state")!),
    ).toEqual({
      recipient: RAINBOW,
      alias: "Rainbow",
      go: true,
    })
  })

  it.each([
    ["the manifest has no factory", Network.SANDBOX, () => Promise.resolve({})],
    [
      "the manifest has no executor to price the swaps against",
      Network.SANDBOX,
      () => Promise.resolve({ ...STACK, operationExecutor: undefined }),
    ],
    ["the tuple cannot be read", Network.SANDBOX, () => Promise.reject(new Error("down"))],
    ["the network has no swap stack and no manifest", Network.TESTNET, undefined],
  ])("offers the existing address alone when %s", async (_, network, tuple) => {
    env.network = network
    env.tuple = tuple
    await render()
    expect(titles()).toEqual(["Withdraw to a new address"])
    expect(container.querySelector("[aria-expanded]")).toBeNull()
    await click(options()[0]!)
    expect(location()).toBe("/withdraw/existing")
  })

  it("offers ether.fi with the existing address when only the swap factory and executor are named", async () => {
    env.tuple = () => Promise.resolve({ swapEscrowFactoryV2: "0x11", operationExecutor: "0x12" })
    await render()
    expect(titles()).toEqual(["Withdraw to a new address", "Withdraw to ether.fi"])
  })

  it("keeps the cards under the sheet on /withdraw/existing", async () => {
    await render("/withdraw/existing")
    expect(titles()).toHaveLength(3)
    expect(container.querySelector("[data-sheet]")).not.toBeNull()
  })

  it("reports the picker open once it shows on its own, never under a branch's sheet", async () => {
    fireEvent.mockClear()
    await render("/withdraw/existing")
    expect(fireEvent).not.toHaveBeenCalled()
    await act(async () => root.unmount())
    root = createRoot(container)
    await render()
    await click(options().find((o) => o.textContent!.includes("new address"))!)
    expect(location()).toBe("/withdraw/existing")
    expect(fireEvent.mock.calls).toEqual([["withdraw_opened", { method: "picker" }]])
  })

  it("shows the frame with no options while the tuple is pending", async () => {
    env.tuple = undefined
    await render()
    expect(text()).toContain("Withdraw")
    expect(options()).toHaveLength(0)
  })

  it.each([
    ["fresh address", "/withdraw/fresh"],
    ["new address", "/withdraw/existing"],
    ["ether.fi", "/withdraw/etherfi"],
  ])("opens the %s branch from its card", async (name, route) => {
    await render()
    await click(options().find((o) => o.textContent!.includes(name))!)
    expect(location()).toBe(route)
  })
})
