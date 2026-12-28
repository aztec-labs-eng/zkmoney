import { act, createElement } from "react"
import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { useEthPayoutAvailable } from "@obsidion/wallet-features/flows/withdraw/useSwapAvailability"
import { DEMO_OXIDE_TUPLE } from "../../../src/dev/demoFixtures"
import { assignReads } from "../../support/fakeReads"
import { pageRoot } from "../../support/page"
import { openTestSession } from "../../support/session"

describe("useEthPayoutAvailable", () => {
  const ADAPTERS = { makerPsm: "0xa1", uniswapV3: "0xa2", weth: "0xa3" }
  const portal = (byte: string) => `0x${byte.repeat(20)}` as const
  const tuple = { ...DEMO_OXIDE_TUPLE, bridgeKey: "dai", feeJar: `0x${"6a".repeat(20)}` }

  /** What the hook answers for the pinned deployment, or for `source`, on an executor with `adapters`. */
  async function answer(adapters: Record<string, string>, source?: typeof tuple) {
    const session = openTestSession({
      config: { network: Network.MAINNET, features: {} } as never,
    })
    assignReads(session.page.chain, {
      oxideTuple: async () => tuple,
      multiStepExecutor: async () => ({ id: "fea-multistep", address: "0xe0", adapters }),
    })
    const host = document.createElement("div")
    const Probe = () => createElement("span", null, String(useEthPayoutAvailable(session, source)))
    await act(async () => pageRoot(host).render(createElement(Probe)))
    await act(async () => {})
    return host.textContent
  }

  it.each([
    { name: "the pinned deployment", source: undefined },
    { name: "a link's own deployment", source: { ...tuple, portal: portal("1e") } },
  ])("follows the adapters of $name's executor", async ({ source }) => {
    expect(await answer(ADAPTERS, source)).toBe("true")
  })

  it("offers none where the executor lacks an adapter of the swap", async () => {
    // Its own portal: the page caches an answer by deployment.
    const other = { ...tuple, portal: portal("0e") }
    expect(await answer({ weth: "0xa3" }, other)).toBe("false")
  })
})
