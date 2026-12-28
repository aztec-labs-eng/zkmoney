// @vitest-environment node
import { describe, expect, it } from "vitest"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { MultiStepExecutor } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { EXECUTOR_SWAP_ADAPTERS } from "@obsidion/sdk"
import { ethPayoutRail, executorRail } from "../../../src/engine/withdrawals/executorRail"

const address = (byte: string) => `0x${byte.repeat(20)}`
const EXECUTOR: MultiStepExecutor = {
  id: "fea-multistep",
  address: address("e7"),
  adapters: { weth: address("ad") },
}
const TUPLE = {
  bridgeKey: "weth",
  portal: address("70"),
  token: address("c0"),
  feeJar: address("6a"),
} as OxideEnvTuple

const rail = (
  tuple: Partial<OxideEnvTuple> = {},
  adapters: readonly string[] = ["weth"],
  executor: MultiStepExecutor | null = EXECUTOR,
) =>
  executorRail(
    { multiStepExecutor: async () => executor ?? undefined },
    { ...TUPLE, ...tuple },
    adapters,
  )

describe("executorRail", () => {
  it("runs a wrapped ether burn on the deployment's executor, at the fee its fee jar takes", async () => {
    expect(await rail()).toEqual({
      fee: WITHDRAWAL_FEES.weth,
      deployment: {
        executor: EXECUTOR,
        portal: TUPLE.portal,
        token: TUPLE.token,
        feeJar: TUPLE.feeJar,
      },
    })
  })

  it.each([
    { name: "no executor", args: [{}, ["weth"], null] as const },
    { name: "an executor without the route's adapter", args: [{}, ["weth", "uniswapV3"]] as const },
  ])("has no rail on a deployment with $name", async ({ args }) => {
    expect(await rail(...(args as Parameters<typeof rail>))).toBeUndefined()
  })

  it.each([
    { name: "no fee jar", tuple: { feeJar: undefined } },
    { name: "a token with no fee", tuple: { bridgeKey: "susds" } },
    { name: "a bridge with no key", tuple: { bridgeKey: undefined } },
  ])("refuses a deployment with $name, so no burn skips the fee", async ({ tuple }) => {
    await expect(rail(tuple)).rejects.toMatchObject({ code: "config.invalid" })
  })
})

describe("ethPayoutRail", () => {
  const adaptersOf = (kinds: readonly string[]) => ({
    ...EXECUTOR,
    adapters: Object.fromEntries(kinds.map((kind) => [kind, address("ad")])),
  })
  const SWAPS = adaptersOf(EXECUTOR_SWAP_ADAPTERS)
  const pays = async (tuple: Partial<OxideEnvTuple>, executor: MultiStepExecutor | undefined) =>
    (await ethPayoutRail(
      { multiStepExecutor: async () => executor },
      { ...TUPLE, bridgeKey: "dai", ...tuple },
    )) !== undefined

  it("pays out ETH from a DAI burn on an executor with every adapter the swap calls", async () => {
    expect(await pays({}, SWAPS)).toBe(true)
  })

  it.each([
    { name: "no executor", tuple: {}, executor: undefined },
    { name: "only the WETH adapter, as a sandbox has", tuple: {}, executor: adaptersOf(["weth"]) },
    { name: "no fee jar", tuple: { feeJar: undefined }, executor: SWAPS },
    { name: "a token the swap does not take", tuple: { bridgeKey: "weth" }, executor: SWAPS },
  ])("offers none on a deployment with $name", async ({ tuple, executor }) => {
    expect(await pays(tuple, executor)).toBe(false)
  })
})
