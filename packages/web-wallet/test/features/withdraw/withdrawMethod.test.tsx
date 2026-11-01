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
vi.mock("../../../src/lib/analytics", () => ({ fireEvent }))
vi.mock("../../../src/config/env", () => ({
  getConfig: () => ({ network: env.network, l1ChainId: 1 }),
}))
const RAINBOW = "0x5c1A4e9D8b2F71c0a6E3d5B9f8C2e4A7d1b37e02"
const saved = vi.hoisted(() => ({ wallets: [] as object[] }))
vi.mock("../../../src/features/withdraw/WithdrawScreen", () => ({
  useSavedL1Wallets: () => saved.wallets,
}))
vi.mock("../../../src/features/withdraw/useWalletPrivacy", () => ({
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
const bridge = vi.hoisted(() => ({ routes: [] as object[] }))
vi.mock("../../../src/features/withdraw/bridgeOut", () => ({
  bridgeOutChains: () => bridge.routes,
}))
vi.mock("../../../src/features/withdraw/BridgeOutModal", () => ({
  BridgeOutModal: () => <div data-bridge-out />,
}))
// `VITE_BRIDGE_OUT`: on, the landing with the bridge-out banner; off, the method picker.
const flags = vi.hoisted(() => ({ bridgeOut: true }))
vi.mock("../../../src/config/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/features")>()),
  get bridgeOutEnabled() {
    return flags.bridgeOut
  },
}))
vi.mock("../../../src/config/oxideTuple", () => ({
  getOxideTuple: () => env.tuple?.() ?? new Promise(() => {}),
}))

const { WithdrawMethodScreen } = await import("../../../src/features/withdraw/WithdrawMethodScreen")

const Probe = () => {
  const { pathname, state } = useLocation()
  return (
    <output data-location data-state={JSON.stringify(state)}>
      {pathname}
    </output>
  )
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  env.network = Network.SANDBOX
  env.tuple = () => Promise.resolve(STACK)
  saved.wallets = []
  bridge.routes = []
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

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

describe("WithdrawMethodScreen with bridge-out, the landing", () => {
  beforeEach(() => {
    flags.bridgeOut = true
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
    await click(button("Rabby"))
    expect(text()).toContain("Open Rabby and click the address at the top.")
    expect(text()).not.toContain("Open MetaMask")
  })

  it("opens bridge-out at once, with no wallet to connect", async () => {
    bridge.routes = [{ chain: { chainId: 8453, name: "Base", etaMinutes: 2 }, tokens: [] }]
    await render()
    expect(container.querySelector("[data-bridge-out]")).toBeNull()
    await click(container.querySelector("[data-testid='withdraw-bridge-out']")!)
    expect(container.querySelector("[data-bridge-out]")).not.toBeNull()
  })

  it("counts every chain a new address can be withdrawn to", async () => {
    const newAddress = () =>
      container.querySelector("[data-testid='withdraw-new-address']")!.textContent
    await render()
    expect(newAddress()).toContain("1 network")
    act(() => root.unmount())
    root = createRoot(container)
    bridge.routes = [
      { chain: { chainId: 8453, name: "Base", etaMinutes: 2 }, tokens: [] },
      { chain: { chainId: 42161, name: "Arbitrum", etaMinutes: 2 }, tokens: [] },
    ]
    await render()
    expect(newAddress()).toContain("3 networks")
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

  it.each([
    ["fresh address", "/withdraw/fresh"],
    ["ether.fi", "/withdraw/etherfi"],
  ])("opens the %s branch from its card", async (name, route) => {
    await render()
    await click(options().find((o) => o.textContent!.includes(name))!)
    expect(location()).toBe(route)
  })
})

describe("WithdrawMethodScreen without bridge-out, the method picker", () => {
  beforeEach(() => {
    flags.bridgeOut = false
    bridge.routes = [{ chain: { chainId: 8453, name: "Base", etaMinutes: 2 }, tokens: [] }]
  })
  const cards = () =>
    Array.from(container.querySelectorAll(".ww-paymethods b")).map((b) => b.textContent)

  it("offers every method and no bridge-out, with the how-to and Rabby's steps", async () => {
    saved.wallets = [{ address: RAINBOW, name: "Rainbow", entry: {} }]
    await render()
    expect(cards()).toEqual([
      "Withdraw to a fresh address",
      "Withdraw to an existing address",
      "Withdraw to ether.fi",
    ])
    expect(container.querySelector("[data-testid='withdraw-bridge-out']")).toBeNull()
    expect(text()).not.toContain("Rainbow")
    await click(button("Need a fresh address? See how to create one."))
    await click(button("Rabby"))
    expect(text()).toContain("Open Rabby and click the address at the top.")
    expect(text()).not.toContain("Coinbase")
  })

  it("offers the existing address alone without the swap stack", async () => {
    env.network = Network.TESTNET
    env.tuple = undefined
    await render()
    expect(cards()).toEqual(["Withdraw to an existing address"])
    await click(container.querySelector("[data-testid='withdraw-new-address']")!)
    expect(location()).toBe("/withdraw/existing")
  })

  it("reports the picker's open once", async () => {
    fireEvent.mockClear()
    await render()
    await render()
    expect(fireEvent.mock.calls.filter(([e]) => e === "withdraw_opened")).toEqual([
      ["withdraw_opened", { method: "picker" }],
    ])
  })
})
