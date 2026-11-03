import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { Network } from "@obsidion/core/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({
  network: "sandbox" as string,
  l1ChainId: 31337,
  tuple: undefined as (() => Promise<object>) | undefined,
  deployment: undefined as object | undefined,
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
  getConfig: () => ({ network: env.network, l1ChainId: env.l1ChainId }),
}))
vi.mock("../../../src/config/oxideTuple", () => ({
  getOxideTuple: () => env.tuple?.() ?? new Promise(() => {}),
  getOxideDeployment: () =>
    env.deployment ? Promise.resolve(env.deployment) : Promise.reject(new Error("unread")),
}))

const { WithdrawMethodScreen } = await import("../../../src/features/withdraw/WithdrawMethodScreen")

const Probe = () => <output data-location>{useLocation().pathname}</output>

describe("WithdrawMethodScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const options = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(".ww-deposit__connect"))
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
    env.l1ChainId = 31337
    env.tuple = () => Promise.resolve(STACK)
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers every method, fresh framed, with the how-to when the manifest names the stack", async () => {
    await render()
    expect(titles()).toEqual([
      "Withdraw to a fresh address",
      "Withdraw to an existing address",
      "Withdraw to ether.fi",
    ])
    expect(options().map((o) => o.classList.contains("ww-paymethod--best"))).toEqual([
      true,
      false,
      false,
    ])
    expect(options()[2]!.textContent).toContain("USDC or USDT on Ethereum only")

    expect(text()).not.toContain("Open MetaMask")
    await click(button("Need a fresh address? See how to create one."))
    expect(text()).toContain("Open MetaMask and click the account name at the top.")
    await click(button("Rabby"))
    expect(text()).toContain("Open Rabby and click the address at the top.")
    expect(text()).not.toContain("Open MetaMask")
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
    expect(titles()).toEqual(["Withdraw to an existing address"])
    expect(container.querySelector("[aria-expanded]")).toBeNull()
    await click(options()[0]!)
    expect(location()).toBe("/withdraw/existing")
  })

  it("offers ether.fi with the existing address when only the swap factory and executor are named", async () => {
    env.tuple = () => Promise.resolve({ swapEscrowFactoryV2: "0x11", operationExecutor: "0x12" })
    await render()
    expect(titles()).toEqual(["Withdraw to an existing address", "Withdraw to ether.fi"])
  })

  it("offers Peer last on mainnet", async () => {
    env.network = Network.MAINNET
    env.l1ChainId = 1
    await render()
    expect(titles()).toEqual([
      "Withdraw to a fresh address",
      "Withdraw to an existing address",
      "Withdraw to ether.fi",
      "Cash out with Peer",
    ])
    await click(options()[3]!)
    expect(location()).toBe("/withdraw/peer")
  })

  it("cashes out in place when the deployment runs the multi-step route", async () => {
    env.network = Network.MAINNET
    env.l1ChainId = 1
    const a = (byte: string) => `0x${byte.repeat(20)}`
    env.deployment = {
      pinned: { portal: a("0f") },
      deployment: {
        label: "dep",
        rollupVersion: "1",
        bridges: [{ id: "brg-dai", underlying: a("da"), token: a("da"), portal: a("0f") }],
        features: [
          {
            id: "fea-multi-step",
            project: "multi-step",
            bridges: { dai: "brg-dai" },
            contracts: {
              multiStepExecutor: a("a1"),
              makerPsmAdapter: a("a2"),
              cctpAdapter: a("a3"),
              lifiIntentAdapter: a("a4"),
            },
            variables: {
              litePsm: a("b1"),
              usdc: a("b2"),
              lifiInputSettler: a("b3"),
              lifiInputOracle: a("b4"),
              baseLifiOutputSettler: a("b5"),
              baseLifiOutputOracle: a("b6"),
            },
          },
        ],
      },
    }
    await render()
    expect(titles().at(-1)).toBe("Cash out to your bank app")
    expect(titles()).not.toContain("Cash out with Peer")
    await click(options().at(-1)!)
    expect(location()).toBe("/withdraw/cash-out")
    env.deployment = undefined
  })

  it("leaves Peer out on mainnet when the swap outputs are not named", async () => {
    env.network = Network.MAINNET
    env.l1ChainId = 1
    env.tuple = () => Promise.resolve({ ...STACK, operationExecutor: undefined })
    await render()
    expect(titles()).toEqual(["Withdraw to an existing address"])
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
