// @vitest-environment node
/** Who sent an ETH deposit, which leaves no transfer log: read off the blocks before its sweep. */
import { createPace } from "@obsidion/core/cadence"
import { afterEach, describe, expect, it } from "vitest"
import { getAddress, parseAbi, zeroAddress, type Address } from "viem"
import { NATIVE_ETH } from "@obsidion/l1-contracts/deposit_tokens.js"
import { ethSender } from "../../../src/engine/deposits/ethSender"
import { startRuntime, type Runtime } from "../../../src/engine/runtime/runtime"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import { memoryStore } from "../../../src/engine/store/store"
import { readEthSender } from "../../../src/oxide/sipaFunding"
import type { SipaRow } from "../../../src/oxide/sipaRows"
import {
  DAI_ROW,
  FUNDER,
  pipelineWorld,
  SAVINGS_L2_TOKEN,
  SAVINGS_PORTAL,
  type PipelineWorld,
} from "./world"

const ONE = 10n ** 18n
const WETH = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2" as Address
const WETH_ABI = parseAbi(["event Deposit(address indexed dst, uint256 wad)"])
const STRANGER = "0x00000000000000000000000000000000000000ff" as Address
const WETH_ROW: SipaRow = {
  portal: SAVINGS_PORTAL,
  l2Token: SAVINGS_L2_TOKEN,
  token: { address: WETH, symbol: "WETH", decimals: 18 },
  swapped: [{ address: getAddress(NATIVE_ETH.toString()), symbol: "ETH", decimals: 18 }],
  intents: ["deposit"],
}

const runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
})

/** An address its owner paid ETH `gap` blocks before the sweep that wrapped it, claimed. */
async function claimedEth({
  gap = 2n,
  via,
  dust,
}: { gap?: bigint; via?: Address; dust?: bigint } = {}) {
  const w = await pipelineWorld([DAI_ROW, WETH_ROW])
  w.l1.token(WETH, "WETH", 18)
  const sipa = await w.announced(1)
  const block = w.l1.head - 40n
  const paid = w.l1.transfer(zeroAddress, FUNDER, sipa.address, ONE, block - gap, via)
  if (dust) w.l1.transfer(zeroAddress, STRANGER, sipa.address, dust, block - 1n)
  w.l1.setBalance(sipa.address, zeroAddress, 0n)
  const wad = ONE + (dust ?? 0n)
  w.l1.setBalance(sipa.address, WETH, wad)
  const { tx } = w.sweep(sipa, 7n, { t: WETH, row: WETH_ROW, block })
  w.l1.emit(WETH, WETH_ABI, "Deposit", { dst: sipa.address, wad }, { tx, block })
  await w.pass()
  return { w, sipa, paid }
}

/** Runs the task once per call, over the records the pipeline saved. */
async function senders(w: PipelineWorld) {
  await loadRecords(w.store.view)
  const task = ethSender({
    deposits: w.store,
    read: (sipa, sweepTxHash) => readEthSender(w.l1.client, sipa, sweepTxHash),
  })
  const runtime = startRuntime([task], {
    db: w.db,
    milestones: { after: async () => true, reached: () => false },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now: () => Date.now(),
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  return () => runtime.wake(task)
}

describe("ethSender", () => {
  it.each([1n, 10n])("names who sent the ETH %s blocks before its sweep", async (gap) => {
    const { w, sipa, paid } = await claimedEth({ gap })

    await (
      await senders(w)
    )()

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      fundingTxHash: paid,
      fundingFromAddress: getAddress(FUNDER),
      walletAddress: getAddress(FUNDER),
    })
  })

  it("does not take dust sent after the payment for the sender", async () => {
    const { w, sipa } = await claimedEth({ dust: 1n })

    await (
      await senders(w)
    )()

    expect((await w.get(sipa.address))?.fundingFromAddress).toBe(getAddress(FUNDER))
  })

  it.each<[string, Parameters<typeof claimedEth>[0]]>([
    ["a contract paid the ETH", { via: STRANGER }],
    ["the sweep came long after the ETH", { gap: 11n }],
  ])("names nobody when %s, and never asks again", async (_, paid) => {
    const { w, sipa } = await claimedEth(paid)
    const wake = await senders(w)
    await wake()
    const asked = w.l1.calls.length

    await wake()

    expect(await w.get(sipa.address)).toMatchObject({ phase: "claimed", ethSenderRead: true })
    expect((await w.get(sipa.address))?.fundingFromAddress).toBeUndefined()
    expect(w.l1.calls.length).toBe(asked)
  })

  it("asks again after a failed read", async () => {
    const { w, sipa } = await claimedEth()
    const wake = await senders(w)
    w.l1.failing = (c) => c.method === "eth_getTransactionReceipt"
    await wake()
    expect((await w.get(sipa.address))?.ethSenderRead).toBeUndefined()

    w.l1.failing = () => false
    await wake()

    expect((await w.get(sipa.address))?.fundingFromAddress).toBe(getAddress(FUNDER))
  })

  it("keeps the wallet and transaction this device's own funding stamped", async () => {
    const { w, sipa } = await claimedEth()
    const own = { walletAddress: STRANGER, fundingTxHash: `0x${"ab".repeat(32)}` } as const
    await w.store.apply(sipa.address, { type: "fundingSent", fields: own })

    await (
      await senders(w)
    )()

    expect(await w.get(sipa.address)).toMatchObject({
      ...own,
      fundingFromAddress: getAddress(FUNDER),
    })
  })

  it("reads nothing for a deposit whose token transfer named its sender", async () => {
    const w = await pipelineWorld()
    const sipa = await w.announced(1)
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)
    await w.pass()
    const wake = await senders(w)
    const asked = w.l1.calls.length

    await wake()

    expect(w.l1.calls.length).toBe(asked)
  })
})
