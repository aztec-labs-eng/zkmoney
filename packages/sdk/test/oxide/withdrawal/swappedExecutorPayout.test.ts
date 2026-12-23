import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { assertRouteOnExecutor } from "../../../src/oxide/holdings/holdingDeployment.js"
import {
  buildSwappedExecutorPayout,
  decodeSwappedExecutorPayout,
  executorPayoutAdapters,
  quoteSwappedExecutorPayout,
  type ExecutorPayoutOutput,
  type SwappedExecutorPayoutArgs,
} from "../../../src/oxide/withdrawal/executorPayout.js"
import { buildExecutorSwap } from "../../../src/oxide/withdrawal/executorSwap.js"
import { decodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import { ethFor, FEED, fakePools, usdcFor } from "./fakePools.js"

const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
const ADAPTERS = { makerPsm: at(0xa1), curve: at(0xa2), uniswapV3: at(0xa4), weth: at(0xa5) }
const JAR = at(0x6a)
const RECIPIENT = at(0x5e)
const NONCE = `0x${"9a".repeat(32)}` as Hex
const DAI = 10n ** 18n
const RAIL = {
  fee: DAI / 10n,
  deployment: {
    executor: { id: "fea-multistep-v6", address: at(0xe0), adapters: ADAPTERS },
    portal: at(0xb0),
    token: MAINNET_DAI.toString() as Address,
    feeJar: JAR,
  },
}
const GAS = { dai: 5n * DAI, minOut: 2n * 10n ** 15n }
const ARGS = {
  from: AztecAddress.ZERO,
  recipient: RECIPIENT,
  amount: 100n * DAI,
  proverTip: DAI / 100n,
  relayerTip: 2n * DAI,
  recovery: { salt: Fr.random(), account: at(0x7e) },
  nonce: NONCE,
} satisfies Partial<SwappedExecutorPayoutArgs>
const EXECUTED = ARGS.amount - ARGS.proverTip
/** What the payout's own lane gets when a gas share takes the remainder. */
const PAID = EXECUTED - ARGS.relayerTip - RAIL.fee - GAS.dai

type Terms = Pick<SwappedExecutorPayoutArgs, "output" | "minOut" | "gas">
const build = (terms: Terms, over: Partial<SwappedExecutorPayoutArgs> = {}) =>
  buildSwappedExecutorPayout(RAIL, { ...ARGS, ...terms, ...over })

const ROUTES: { name: string; terms: Terms; transfers: bigint[]; steps: Address[] }[] = [
  {
    name: "USDC",
    terms: { output: "USDC", minOut: 95_000_000n },
    transfers: [RAIL.fee],
    steps: [ADAPTERS.makerPsm],
  },
  {
    name: "USDT",
    terms: { output: "USDT", minOut: 95_000_000n },
    transfers: [RAIL.fee],
    steps: [ADAPTERS.curve],
  },
  {
    name: "DAI with a gas share",
    terms: { output: "DAI", minOut: 0n, gas: GAS },
    transfers: [RAIL.fee, PAID],
    steps: [ADAPTERS.makerPsm, ADAPTERS.uniswapV3, ADAPTERS.weth],
  },
  {
    name: "USDC with a gas share",
    terms: { output: "USDC", minOut: 90_000_000n, gas: GAS },
    transfers: [RAIL.fee, PAID],
    steps: [ADAPTERS.makerPsm, ADAPTERS.curve, ADAPTERS.uniswapV3, ADAPTERS.weth],
  },
  {
    name: "USDT with a gas share",
    terms: { output: "USDT", minOut: 90_000_000n, gas: GAS },
    transfers: [RAIL.fee, PAID],
    steps: [ADAPTERS.curve, ADAPTERS.makerPsm, ADAPTERS.uniswapV3, ADAPTERS.weth],
  },
]

describe("buildSwappedExecutorPayout", () => {
  it.each(ROUTES)(
    "pays $name, its ETH last, and reads back off the payload",
    ({ terms, transfers, steps }) => {
      const { operation, payload } = build(terms)

      expect(payload.transfers.map(({ amount }) => amount)).toEqual(transfers)
      expect(payload.steps.map(({ target }) => target)).toEqual(steps)
      expect(new Set(steps)).toEqual(
        new Set(
          executorPayoutAdapters(terms.output, !!terms.gas).map(
            (kind) => ADAPTERS[kind as keyof typeof ADAPTERS],
          ),
        ),
      )
      expect(decodeSwappedExecutorPayout(payload, JAR, EXECUTED)).toEqual({
        recipient: RECIPIENT,
        fee: RAIL.fee,
        output: terms.output,
        minOut: terms.minOut,
        ...(terms.gas && { gas: { ...terms.gas, wethAdapter: ADAPTERS.weth } }),
      })
      expect(decodeWithdrawalMemo(operation.recoveryMemo!)).toEqual({
        executorPayout: { nonce: NONCE },
      })
      expect(() =>
        assertRouteOnExecutor(
          { executor: RAIL.deployment.executor.address, payload },
          RAIL.deployment.executor,
          JAR,
          RECIPIENT,
        ),
      ).not.toThrow()
    },
  )

  it("is refused by the route check when its DAI goes to anyone but the burn's recipient", () => {
    const { payload } = build(ROUTES[2]!.terms)
    expect(() =>
      assertRouteOnExecutor(
        { executor: RAIL.deployment.executor.address, payload },
        RAIL.deployment.executor,
        JAR,
        at(0x99),
      ),
    ).toThrow(expect.objectContaining({ code: "move.routeMismatch" }))
  })

  it("refuses a converted payout with no minimum", () => {
    expect(() => build({ output: "USDC", minOut: 0n })).toThrow("needs a minimum")
  })

  it("refuses an adapter the route does not use as the recipient", () => {
    expect(() => build(ROUTES[0]!.terms, { recipient: ADAPTERS.curve })).toThrow(
      expect.objectContaining({ code: "withdraw.addressBlocked" }),
    )
  })

  it("refuses an amount the gas share, the tips and the fee leave nothing of", () => {
    const charges = ARGS.amount - PAID
    const { terms } = ROUTES[3]!
    expect(() => build(terms, { amount: charges })).toThrow()
    expect(() => build(terms, { amount: charges + 1n })).not.toThrow()
  })
})

describe("decodeSwappedExecutorPayout", () => {
  const { payload } = build(ROUTES[3]!.terms)
  const swap = buildExecutorSwap(RAIL.deployment, { ...ARGS, fee: RAIL.fee, minOut: 1n }).payload

  it.each([
    { name: "a fee paid to another address", payload, jar: at(0x99) },
    { name: "an ETH swap", payload: swap, jar: JAR },
    {
      name: "a gas share without its unwrap",
      payload: { ...payload, steps: payload.steps.slice(0, -1) },
      jar: JAR,
    },
    {
      name: "a gas share paid to someone else",
      payload: {
        ...payload,
        steps: [
          build(ROUTES[3]!.terms, { recipient: at(0x99) }).payload.steps[0]!,
          ...payload.steps.slice(1),
        ],
      },
      jar: JAR,
    },
    {
      name: "a third transfer",
      payload: { ...payload, transfers: [...payload.transfers, { amount: 1n, recipient: JAR }] },
      jar: JAR,
    },
  ])("reads $name as no payout", ({ payload, jar }) => {
    expect(decodeSwappedExecutorPayout(payload, jar, EXECUTED)).toBeUndefined()
  })
})

describe("quoteSwappedExecutorPayout", () => {
  const quote = (
    client: PublicClient,
    output: ExecutorPayoutOutput,
    daiForGas: bigint,
    amount = ARGS.amount,
  ) =>
    quoteSwappedExecutorPayout(client, { feed: FEED }, RAIL, {
      recipient: RECIPIENT,
      amount,
      proverTip: ARGS.proverTip,
      output,
      daiForGas,
    })

  it.each([
    { output: "USDC", daiForGas: 0n },
    { output: "USDT", daiForGas: GAS.dai },
    { output: "DAI", daiForGas: GAS.dai },
  ] as const)(
    "prices $output with $daiForGas DAI for gas off what the fee and both tips leave",
    async ({ output, daiForGas }) => {
      const { client, simulated } = fakePools(ADAPTERS)

      const { tip, amountOut, gasOut } = await quote(client, output, daiForGas)

      expect(tip.relayerTip).toBeGreaterThan(0n)
      const dai = EXECUTED - RAIL.fee - tip.relayerTip - daiForGas
      expect(amountOut).toBe(output === "DAI" ? dai : usdcFor(dai))
      expect(gasOut).toBe(daiForGas > 0n ? ethFor(usdcFor(daiForGas)) : undefined)
      expect(simulated.at(-1)?.[0]).toEqual({ amount: RAIL.fee, recipient: JAR })
    },
  )

  it("names no output when the tip leaves nothing, but still prices a gas share", async () => {
    const { client } = fakePools(ADAPTERS)
    const { tip } = await quote(client, "USDC", GAS.dai)
    const charges = tip.relayerTip + RAIL.fee + ARGS.proverTip

    expect(await quote(client, "USDC", 0n, charges)).not.toHaveProperty("amountOut")
    expect(await quote(client, "USDC", GAS.dai, charges + GAS.dai)).toMatchObject({
      amountOut: 0n,
      gasOut: ethFor(usdcFor(GAS.dai)),
    })
  })
})
