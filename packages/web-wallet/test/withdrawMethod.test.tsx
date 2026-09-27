import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, useLocation } from "react-router-dom"
import { Network } from "@obsidion/core/constants"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const env = vi.hoisted(() => ({
  network: "sandbox" as string,
  tuple: undefined as (() => Promise<{ swapEscrowFactory?: string }>) | undefined,
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: env.network }) }))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: () => env.tuple?.() ?? new Promise(() => {}),
}))
vi.mock("../src/features/withdraw/WithdrawScreen", () => ({
  WithdrawScreen: ({ backTo }: { backTo: string }) => <p data-existing>{backTo}</p>,
}))

const { WithdrawMethodScreen } = await import("../src/features/withdraw/WithdrawMethodScreen")

const Probe = () => <output data-location>{useLocation().pathname}</output>

describe("WithdrawMethodScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const text = () => container.textContent ?? ""
  const options = () => Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
  const existing = () => container.querySelector("[data-existing]")?.textContent
  const location = () => container.querySelector("[data-location]")?.textContent
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!
  const click = (el: Element) => act(async () => (el as HTMLElement).click())
  const render = () =>
    act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/withdraw"]}>
          <Probe />
          <WithdrawMethodScreen />
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    env.network = Network.SANDBOX
    env.tuple = () => Promise.resolve({ swapEscrowFactory: "0x11" })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("offers both methods, fresh picked, with the how-to when the manifest names a factory", async () => {
    await render()
    expect(options().map((o) => o.getAttribute("aria-checked"))).toEqual(["true", "false"])

    expect(text()).not.toContain("Open MetaMask")
    await click(button("Need a fresh address? See how to create one."))
    expect(text()).toContain("Open MetaMask and click the account name at the top.")
    await click(button("Rabby"))
    expect(text()).toContain("Open Rabby and click the address at the top.")
    expect(text()).not.toContain("Open MetaMask")
  })

  it.each([
    ["the manifest has no factory", Network.SANDBOX, () => Promise.resolve({})],
    ["the tuple cannot be read", Network.SANDBOX, () => Promise.reject(new Error("down"))],
    ["the network has no swap stack and no manifest", Network.TESTNET, undefined],
  ])("renders the existing form in place, backing out home, when %s", async (_, network, tuple) => {
    env.network = network
    env.tuple = tuple
    await render()
    expect(options()).toHaveLength(0)
    expect(existing()).toBe("/")
  })

  it("shows the frame with no options while the tuple is pending", async () => {
    env.tuple = undefined
    await render()
    expect(text()).toContain("Select withdrawal method")
    expect(options()).toHaveLength(0)
  })

  it("backs out to the wallet home from the method step", async () => {
    await render()
    await click(container.querySelector('button[aria-label="Back"]')!)
    expect(location()).toBe("/")
  })

  it.each([
    ["fresh address", "/withdraw/fresh"],
    ["existing address", "/withdraw/existing"],
  ])("continues to the %s branch once that card is picked", async (name, route) => {
    await render()
    await click(options().find((o) => o.textContent!.includes(name))!)
    const checked = options().filter((o) => o.getAttribute("aria-checked") === "true")
    expect(checked.map((o) => o.textContent!.includes(name))).toEqual([true])
    await click(button("Continue"))
    expect(location()).toBe(route)
  })
})
