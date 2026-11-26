import { act, createElement } from "react"
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  useFreshAddressAvailable,
  useSwapEscrowAvailable,
} from "@obsidion/wallet-features/flows/withdraw/useSwapAvailability"
import { openTestSession } from "../../../support/session"
import { pageRoot } from "../../../support/page"

describe.each([
  ["useFreshAddressAvailable", useFreshAddressAvailable],
  ["useSwapEscrowAvailable", useSwapEscrowAvailable],
])("%s", (_, hook) => {
  it("opens under the showcase flag without reading the manifest", async () => {
    const session = openTestSession({
      config: { network: Network.TESTNET, features: {}, swapRouteShowcase: true } as never,
    })
    const { chain } = session.page
    const host = document.createElement("div")
    const Probe = () => createElement("span", null, String(hook(session)))
    await act(async () => pageRoot(host).render(createElement(Probe)))
    expect(host.textContent).toBe("true")
    expect(chain.oxideTuple.get()).toEqual({ status: "pending", refreshing: true })
  })
})
