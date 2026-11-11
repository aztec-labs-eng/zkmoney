import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { Network } from "@obsidion/core/constants"
import { testQuery } from "../../support/query"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const { WithdrawFiatScreen } = await import(
  "../../../src/features/withdraw/WithdrawFiatScreen/WithdrawFiatScreen"
)
const { openTestSession } = await import("../../support/session")

const env = { network: Network.SANDBOX as string, l1ChainId: 31337, features: {} }
/** Every contract the fresh-address withdrawal that funds a Peer sale reads. */
const STACK = {
  swapEscrowFactoryV2: "0x11",
  operationExecutor: "0x12",
  accountFactory: "0x13",
  l2Broadcaster: "0x14",
  plainWithdrawalExecutor: "0x15",
}

const Probe = () => <output data-location>{useLocation().pathname}</output>

describe("WithdrawFiatScreen", () => {
  let container: HTMLDivElement
  let root: Root

  const options = () =>
    Array.from(container.querySelectorAll<HTMLButtonElement>(".ww-deposit__connect"))
  const location = () => container.querySelector("[data-location]")?.textContent

  const render = (network: Network, l1ChainId: number) =>
    act(async () => {
      env.network = network
      env.l1ChainId = l1ChainId
      root.render(
        <MemoryRouter initialEntries={["/withdraw/fiat"]}>
          <Probe />
          <Routes>
            <Route path="/withdraw/fiat" element={<WithdrawFiatScreen />} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>,
      )
    })

  beforeEach(() => {
    const { chain } = openTestSession({ config: env as never }).page
    chain.oxideTuple = testQuery()<[], unknown>("t", {
      load: () => Promise.resolve(STACK),
    })() as never
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("opens Peer on mainnet and holds the Transak demo, which runs on staging", async () => {
    await render(Network.MAINNET, 1)
    expect(options().map((o) => o.disabled)).toEqual([false, true])
    await act(async () => options()[0]!.click())
    expect(location()).toBe("/withdraw/fiat/peer")
  })

  it("holds Peer off mainnet", async () => {
    await render(Network.SANDBOX, 31337)
    expect(options()[0]!.disabled).toBe(true)
  })
})
