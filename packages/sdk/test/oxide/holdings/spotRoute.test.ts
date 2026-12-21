import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideBridge } from "@obsidion/core/oxide"
import { UniswapV3AdapterAbi } from "@obsidion/l1-contracts/artifacts.js"
import type { Step } from "@obsidion/l1-contracts/multi_step/index.js"
import { decodeFunctionData, getAddress } from "viem"
import type { Address, Hex, PublicClient } from "viem"
import { mappingSlot } from "../../../src/oxide/escrow/swapOnWithdrawSimulator.js"
import { PSM_MAINNET } from "../../../src/oxide/holdings/conversions/psm.js"
import { MOVE_RECOVERY_CHUNKS, buildMove } from "../../../src/oxide/holdings/moveRoute.js"
import {
  readSpotRoute,
  spotTipToken,
  type TradedSpotHolding,
} from "../../../src/oxide/holdings/spotRoute.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import {
  DAI,
  HELD_PORTAL,
  MAIN_PORTAL,
  MAKER_PSM_ADAPTER,
  MULTI_STEP,
  UNISWAP_V3_ADAPTER,
  USDC,
} from "./holdingFixtures.js"

const WETH = getAddress("0x000000000000000000000000000000000000e7e7")
const PSM = getAddress(PSM_MAINNET.litePsm)
const FEED = getAddress("0x000000000000000000000000000000000000feed")
const SCALE = 10n ** 12n
const ONE = 10n ** 18n
/** USDC per whole ether. */
const PRICE = 2_000_000_000n
const SLIPPAGE_BPS = 100

const bridge = (key: string, underlying: Address, portal: Address) =>
  ({ key, underlying, token: underlying, portal, l2Token: "0x01" } as unknown as OxideBridge)

const spot = (path = [{ fee: 500, token: USDC as string }], key = "weth"): TradedSpotHolding => ({
  id: "eth",
  kind: "spot",
  l2Token: "0x01",
  held: bridge(key, WETH.toLowerCase() as Address, HELD_PORTAL),
  price: { kind: "defillama", coin: `ethereum:${WETH}` },
  trade: {
    base: bridge("dai", DAI.toLowerCase() as Address, MAIN_PORTAL),
    executor: MULTI_STEP,
    conversion: "UniswapV3",
    path,
    maxSlippageBps: SLIPPAGE_BPS,
  },
})

/** What a step pays for `amount` of its input: the PSM at par, the pools at `PRICE`. */
const pays = (step: { to: Address; data: Hex }, amount: bigint) => {
  if (step.to === MAKER_PSM_ADAPTER) return amount / SCALE
  const { args } = decodeFunctionData({ abi: UniswapV3AdapterAbi, data: step.data })
  const selling = (args[0] as Hex).toLowerCase().startsWith(WETH.toLowerCase())
  return selling ? (amount * PRICE * SCALE) / ONE : (amount * ONE) / PRICE
}

/** A LitePSM of USDC, and simulations whose step pays as `pays` says. */
function fakeChain() {
  const client = {
    getChainId: async () => 1,
    getBlock: async () => ({}),
    readContract: async ({ address, functionName, args = [], stateOverride }: never) => {
      if (address === PSM) {
        return { dai: DAI, gem: USDC, to18ConversionFactor: SCALE }[functionName]
      }
      if (functionName !== "balanceOf") throw new Error(`unexpected ${functionName} on ${address}`)
      const wanted = mappingSlot((args as [Address])[0], 0n)
      const [funded] = (stateOverride ?? []) as { stateDiff: { slot: Hex; value: Hex }[] }[]
      const hit = funded?.stateDiff.find((entry) => entry.slot === wanted)
      return hit ? BigInt(hit.value) : 0n
    },
    simulateBlocks: async ({ blocks: [block] }: never) => {
      const { calls, stateOverrides } = block as {
        calls: { to: Address; data?: Hex; functionName?: string }[]
        stateOverrides: [{ stateDiff: [{ value: Hex }] }]
      }
      const amount = BigInt(stateOverrides[0].stateDiff[0].value)
      let held = 0n
      return [
        {
          calls: calls.map((call) => {
            if (call.functionName === "balanceOf") return { status: "success", result: held }
            held += pays(call as { to: Address; data: Hex }, amount)
            return { status: "success" }
          }),
        },
      ]
    },
  }
  return client as unknown as PublicClient
}

const shape = (steps: Step[]) => steps.map((step) => [step.adapter, step.fn, step.in, step.out])

const swapPath = (step: Step | undefined) =>
  (
    decodeFunctionData({
      abi: UniswapV3AdapterAbi,
      data: step!.encode({ amount: 1n, recipient: WETH }),
    }).args[0] as Hex
  ).toLowerCase()

const packed = (...parts: (Address | number)[]) =>
  `0x${parts
    .map((part) =>
      typeof part === "number" ? part.toString(16).padStart(6, "0") : part.slice(2).toLowerCase(),
    )
    .join("")}`

describe("a spot asset's trade route", () => {
  it("buys through the PSM and the path's pool, and sells along the path then to DAI", async () => {
    const { conversion, terms } = await readSpotRoute(fakeChain(), spot())
    const buy = conversion.steps("in", 1n)
    const sell = conversion.steps("out", 1n)
    expect({ in: shape(buy), out: shape(sell), terms: terms.steps("in", 1n) }).toEqual({
      in: [
        [MAKER_PSM_ADAPTER, "psmBuyGem", DAI, USDC],
        [UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", USDC, WETH],
      ],
      out: [[UNISWAP_V3_ADAPTER, "uniswapV3ExactIn", WETH, DAI]],
      terms: [],
    })
    expect(swapPath(buy[1])).toBe(packed(USDC, 500, WETH))
    expect(swapPath(sell[0])).toBe(packed(WETH, 500, USDC, PSM_MAINNET.exitPoolFee, DAI))
  })

  it("floors each leg at its simulated quote less the trade's slippage", async () => {
    const { conversion } = await readSpotRoute(fakeChain(), spot())
    const bought = (100n * ONE) / 2_000n
    expect(await conversion.quote("in", 100n * ONE)).toEqual({
      out: bought,
      fee: 0n,
      minOut: (bought * 99n) / 100n,
    })
    expect(await conversion.quote("out", ONE)).toEqual({
      out: 2_000n * ONE,
      fee: 0n,
      minOut: 1_980n * ONE,
    })
  })

  it("refuses a path that does not end in the PSM's gem", async () => {
    await expect(
      readSpotRoute(fakeChain(), spot([{ fee: 500, token: DAI }])),
    ).rejects.toMatchObject({ code: "move.routeMismatch" })
  })

  it.each(["in", "out"] as const)(
    "builds a trade %s within the six-chunk budget",
    async (direction) => {
      const built = buildMove(await readSpotRoute(fakeChain(), spot()), {
        direction,
        minOut: 1n,
        conversionMinOut: 1n,
        recipientCommitment: `0x${"01".repeat(32)}`,
        from: AztecAddress.fromNumberUnsafe(2),
        amount: ONE,
        proverTip: 0n,
        relayerTip: 1n,
        recovery: { salt: new Fr(3n), account: `0x${"0a".repeat(20)}` },
        recoveryMemo: encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"aa".repeat(32)}` } }),
      })
      expect(built.recoveryChunks).toBeLessThanOrEqual(MOVE_RECOVERY_CHUNKS)
    },
  )

  it("prices a sale's tip in wrapped ether as ETH, and a buy's at the default", () => {
    expect(spotTipToken(spot(), "out", { feed: FEED })).toEqual({
      kind: "feed",
      feed: FEED,
      decimals: 18,
    })
    expect(spotTipToken(spot(), "in", { feed: FEED })).toBeUndefined()
  })

  it("refuses to price a sale of an asset that is not wrapped ether", () => {
    expect(() => spotTipToken(spot(undefined, "wbtc"), "out", { feed: FEED })).toThrow(
      expect.objectContaining({ code: "holding.unsupported" }),
    )
  })
})
