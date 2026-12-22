// @vitest-environment node
/** A deployment's withdrawal executor: read once per session, checked against the portal. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { encodeAbiParameters, getAddress, toFunctionSelector, type Address, type Hex } from "viem"
import { mainnet } from "viem/chains"
import { createPace } from "@obsidion/core/cadence"
import { directPayout, withdrawalExecutor } from "../../../src/engine/withdrawals/withdrawalFee"
import { withdrawalReads } from "../../../src/engine/withdrawals/executorReads"
import { l1PublicClient } from "../../../src/engine/page/pageChain"
import { queries } from "../../../src/engine/runtime/query"
import { memoryStore } from "../../../src/engine/store/store"

const PORTAL = getAddress(`0x${"0b".repeat(20)}`)
const OTHER_PORTAL = getAddress(`0x${"0c".repeat(20)}`)
const BENEFICIARY = getAddress(`0x${"0d".repeat(20)}`)
const FEE = 25_000n

let next = 1
const executorAddress = (): Address => getAddress(`0x${(next++).toString(16).padStart(40, "e")}`)

const word = (type: "address" | "uint256", value: Address | bigint) =>
  encodeAbiParameters([{ type }], [value as never])

/** An L1 node whose executors serve `portal`; `failures` reads reject first. */
function node(portal: Address, failures = 0) {
  const answers: Record<Hex, Hex> = {
    [toFunctionSelector("PORTAL()")]: word("address", portal),
    [toFunctionSelector("FEE()")]: word("uint256", FEE),
    [toFunctionSelector("BENEFICIARY()")]: word("address", BENEFICIARY),
  }
  const calls: Hex[] = []
  const fetch = vi.fn(async (_url: string, init: { body: string }) => {
    if (failures-- > 0) throw new TypeError("rpc down")
    const parsed = JSON.parse(init.body) as RpcCall | RpcCall[]
    const reply = (call: RpcCall) => {
      const selector = call.params[0].data.slice(0, 10) as Hex
      calls.push(selector)
      return { jsonrpc: "2.0", id: call.id, result: answers[selector] }
    }
    const body = Array.isArray(parsed) ? parsed.map(reply) : reply(parsed)
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetch)
  return { calls }
}
type RpcCall = { id: number; params: [{ data: Hex }] }

const tuple = (executor: Address, portal = PORTAL, stablecoin = executorAddress()) =>
  ({
    plainWithdrawalExecutor: executor,
    stablecoinWithdrawalExecutor: stablecoin,
    portal,
  } as unknown as OxideEnvTuple)
/** The page's executor reads, over an L1 client that reaches the stubbed node. */
const pageReads = () =>
  withdrawalReads(
    () => l1PublicClient({ l1Chain: mainnet, l1RpcUrl: "http://l1.test" }),
    queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() }),
  )
afterEach(() => vi.unstubAllGlobals())

describe("withdrawalExecutor", () => {
  it("reads the executor's portal, fee and beneficiary once for the session", async () => {
    const reads = pageReads()
    const { calls } = node(PORTAL)
    const address = executorAddress()
    const executor = await withdrawalExecutor(reads, tuple(address), "plain")
    expect(executor).toEqual({
      address,
      kind: "plain",
      portal: PORTAL,
      fee: FEE,
      beneficiary: BENEFICIARY,
    })
    await expect(withdrawalExecutor(reads, tuple(address), "plain")).resolves.toBe(executor)
    expect(calls).toHaveLength(3)
  })

  it("reads the executor the payout pays: the stablecoin one for a burn to its recipient", async () => {
    const reads = pageReads()
    node(PORTAL)
    const plain = executorAddress()
    const stablecoin = executorAddress()
    const deployment = tuple(plain, PORTAL, stablecoin)
    await expect(withdrawalExecutor(reads, deployment, "stablecoin")).resolves.toMatchObject({
      address: stablecoin,
    })
    await expect(withdrawalExecutor(reads, deployment, "plain")).resolves.toMatchObject({
      address: plain,
    })
  })

  it("refuses an executor that serves another portal", async () => {
    const reads = pageReads()
    node(OTHER_PORTAL)
    await expect(withdrawalExecutor(reads, tuple(executorAddress()), "stablecoin")).rejects.toThrow(
      OTHER_PORTAL,
    )
  })
})

describe("directPayout", () => {
  const JAR = getAddress(`0x${"6a".repeat(20)}`)
  const onDeployment = (executor?: Address) => ({
    ...pageReads(),
    multiStepExecutor: async () =>
      executor && { id: "fea-multistep", address: executor, adapters: {} },
  })
  const deployment = () =>
    ({
      ...tuple(executorAddress()),
      bridgeKey: "dai",
      token: OTHER_PORTAL,
      feeJar: JAR,
    } as OxideEnvTuple)

  it("pays through the deployment's MultiStepExecutor, at the fee its fee jar takes", async () => {
    const address = executorAddress()
    const paid = await directPayout(onDeployment(address), deployment())
    expect(paid).toMatchObject({ address, fee: WITHDRAWAL_FEES.dai, beneficiary: JAR })
    expect(paid.rail?.deployment).toMatchObject({ portal: PORTAL, feeJar: JAR })
  })

  it("pays through the stablecoin executor on a deployment with no MultiStepExecutor", async () => {
    node(PORTAL)
    const retired = deployment()
    expect(await directPayout(onDeployment(), retired)).toEqual({
      address: retired.stablecoinWithdrawalExecutor,
      fee: FEE,
      beneficiary: BENEFICIARY,
    })
  })
})

describe("withdrawalExecutorAt", () => {
  it("reads each kind under its own key, whatever the address's case", async () => {
    const reads = pageReads()
    const { calls } = node(PORTAL)
    const address = executorAddress()
    const plain = await reads.withdrawalExecutorAt(address).read()
    await expect(reads.withdrawalExecutorAt(address.toLowerCase() as Address).read()).resolves.toBe(
      plain,
    )
    const sky = await reads.withdrawalExecutorAt(address, "sky").read()
    expect([plain.kind, sky.kind, sky.fee]).toEqual(["plain", "sky", 0n])
    expect(calls).toHaveLength(4)
  })

  it("drops a failed read, so the next call reads again", async () => {
    const reads = pageReads()
    const address = executorAddress()
    node(PORTAL, Infinity)
    await expect(reads.withdrawalExecutorAt(address, "sky").read()).rejects.toThrow()
    node(PORTAL)
    await expect(reads.withdrawalExecutorAt(address, "sky").read()).resolves.toMatchObject({
      portal: PORTAL,
    })
  })
})
