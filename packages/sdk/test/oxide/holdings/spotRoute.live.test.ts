// Quotes a buy and a sale of ETH on the staging deployment, read from its manifest, against real
// mainnet: each quote simulates the route through the deployment's `MultiStepExecutor` with its
// floors applied. Runs only with ETH_RPC_URL set:
//   pnpm exec vitest run --config vitest.sandbox.config.ts test/oxide/holdings/spotRoute.live.test.ts
import { describe, expect, it } from "vitest"
import { deploymentSpotHoldings, pinnedOxideDeployment } from "@obsidion/core/oxide"
import { createPublicClient, formatUnits, http, parseEther, zeroHash } from "viem"
import { mainnet } from "viem/chains"
import {
  SIMULATION_COMMITMENT,
  quoteMove,
  simulateExecutorRoute,
} from "../../../src/oxide/holdings/moveQuote.js"
import { compileMove, moveEnds } from "../../../src/oxide/holdings/moveRoute.js"
import {
  readSpotRoute,
  spotTipToken,
  type TradedSpotHolding,
} from "../../../src/oxide/holdings/spotRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"

const MANIFEST = "https://cdn.staging.zk.money/manifest/v6/v6-staging/releases.json"
const DAI_PORTAL = "0x5A97eE89b45628441D2884a2Ce274BeEbe8D0Eb8"
const ETH = {
  id: "eth",
  portal: "0xf8C85A40C4ef394a680ED22972fbF68861c070A3",
  price: { kind: "defillama", coin: "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" },
  base: DAI_PORTAL,
  conversion: "UniswapV3",
  path: [{ fee: 500, token: "0xA0b86991c6218b36c1d19d4a2e9Eb0cE3606eB48" }],
  maxSlippageBps: 100,
}
const rpc = process.env.ETH_RPC_URL

describe.skipIf(!rpc)("ETH trades on the staging deployment, against mainnet", () => {
  const client = createPublicClient({ chain: mainnet, transport: http(rpc) })
  const eth = { chainId: 1n }
  const recoveryMemo = encodeWithdrawalMemo({ vaultMove: { nonce: zeroHash } })

  async function staging() {
    const manifest = await (await fetch(MANIFEST)).json()
    const { deployment } = pinnedOxideDeployment(manifest, { portal: DAI_PORTAL })
    const { holdings, rejected } = deploymentSpotHoldings(deployment, [ETH])
    expect(rejected).toEqual([])
    const holding = holdings[0] as TradedSpotHolding
    return { holding, route: await readSpotRoute(client, holding) }
  }

  it.each([
    ["in", parseEther("100"), 18, "DAI", "WETH"],
    ["out", parseEther("0.05"), 18, "WETH", "DAI"],
  ] as const)(
    "quotes a trade %s whose simulated route runs",
    async (direction, amount, d, from, to) => {
      const { holding, route } = await staging()
      const tipToken = spotTipToken(holding, direction, eth)
      const quote = await quoteMove(client, route, {
        direction,
        amount,
        bufferBps: 0n,
        eth,
        recoveryMemo,
        ...(tipToken ? { tipToken } : {}),
      })
      console.log(
        [
          `${direction === "in" ? "buy" : "sell"} ${formatUnits(amount, d)} ${from}`,
          `  relayer tip  ${formatUnits(quote.relayerTip, d)} ${from} (min payout ${formatUnits(
            quote.minPayout,
            d,
          )})`,
          `  routed       ${formatUnits(quote.routed, d)} ${from}`,
          `  expected out ${formatUnits(quote.conversionOut, 18)} ${to}`,
          `  minOut       ${formatUnits(quote.conversionMinOut, 18)} ${to}`,
          `  route gas    ${quote.routeGas} (release ${quote.gasUsed})`,
        ].join("\n"),
      )
      expect(quote.routed).toBe(amount - quote.relayerTip)
      expect(quote.conversionMinOut).toBe((quote.conversionOut * 99n) / 100n)
      expect(quote.conversionOut).toBeGreaterThan(0n)
      // The floor binds: the same route held to more than the swap pays reverts.
      const { source } = moveEnds(route.deployment, direction)
      const over = compileMove(route, {
        direction,
        minOut: 1n,
        conversionMinOut: quote.conversionOut * 2n,
        recipientCommitment: SIMULATION_COMMITMENT,
      })
      await expect(
        simulateExecutorRoute(client, route.deployment, source, over.route, {
          executed: amount,
          relayerTip: quote.relayerTip,
        }),
      ).rejects.toMatchObject({ code: "move.routeUnread" })
    },
  )
})
