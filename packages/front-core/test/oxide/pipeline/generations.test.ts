// @vitest-environment node
/**
 * Earlier SIPA sets: a deployment that replaced its factory, table and implementations still holds
 * the addresses handed out under the set before. Discovery reads an event's address under each one.
 */
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { FEE, L2_TOKEN, pipelineWorld, salt, TUPLE, type PipelineWorld } from "./world"

const ONE = 10n ** 18n
const OLD_FACTORY = "0x00000000000000000000000000000000000001f1" as Address
const OLD_TABLE = "0x00000000000000000000000000000000000001f2" as Address
const OLD_IMPL = "0x00000000000000000000000000000000000001f3" as Address

const REPLACED: OxideEnvTuple = {
  ...TUPLE,
  priorSipaGenerations: [
    { sipaFactory: OLD_FACTORY, forwardingTable: OLD_TABLE, depositSIPAImplementation: OLD_IMPL },
  ],
}

/** An event the account's PXE holds for an address handed out under the earlier set. */
async function earlierAddress(w: PipelineWorld, n: number) {
  w.l1.contract(OLD_TABLE, "table")
  w.l1.contract(OLD_FACTORY, "factory")
  const sipa = await w.derive(salt(n), {
    sipaFactory: OLD_FACTORY,
    forwardingTable: OLD_TABLE,
    implementation: OLD_IMPL,
  })
  w.l2.emit(L2_TOKEN, sipa.recipient, { salt: sipa.salt, intentHash: sipa.intentHash })
  return sipa
}

const scan = { tuple: REPLACED }

describe("earlier SIPA sets", () => {
  it("files a swept deposit at its earlier set's address, with that set's origin, priced on its table, and claims it", async () => {
    const w = await pipelineWorld()
    const sipa = await earlierAddress(w, 1)
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)

    const { claimed } = await w.pass({ scan, claim: { tuple: REPLACED } })

    expect(claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      fee: FEE.toString(),
      origin: {
        protocol: "account",
        sipaFactory: OLD_FACTORY,
        forwardingTable: OLD_TABLE,
        implementation: OLD_IMPL,
      },
    })
    expect(w.l1.count({ to: OLD_TABLE.toLowerCase(), fn: "rowFor" })).toBeGreaterThan(0)
  })

  it("files a funded, unswept earlier-set address with what it holds", async () => {
    const w = await pipelineWorld()
    const sipa = await earlierAddress(w, 1)
    w.pay(sipa.address, ONE)

    await w.pass({ scan })

    expect(await w.get(sipa.address)).toMatchObject({
      heldBalance: ONE.toString(),
      origin: { sipaFactory: OLD_FACTORY },
    })
  })

  it("keeps reading an unfunded event's earlier-set address, and files it once funds arrive", async () => {
    const w = await pipelineWorld()
    const sipa = await earlierAddress(w, 1)
    await w.pass({ scan })
    expect(await w.get(sipa.address)).toBeUndefined()

    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)
    await w.pass({ scan, claim: { tuple: REPLACED } })

    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      origin: { sipaFactory: OLD_FACTORY },
    })
  })

  it("reads every event's earlier-set addresses in the pass's own requests", async () => {
    const w = await pipelineWorld()
    w.l1.contract(OLD_FACTORY, "factory")
    for (const n of [1, 2, 3]) await w.announced(n)

    await w.scan(scan)
    w.l1.head += 1n
    w.l1.calls.length = 0
    await w.scan(scan)

    expect(w.l1.count({ method: "eth_getLogs" })).toBe(3)
    expect(w.l1.count({ fn: "aggregate3" })).toBe(1)
  })

  it("stops reading the earlier-set address once the event's own address shows funds", async () => {
    const w = await pipelineWorld()
    const sipa = await w.announced(1)
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n)
    await w.pass({ scan, claim: { tuple: REPLACED } })
    w.l1.contract(OLD_TABLE, "table")
    const earlier = await w.derive(salt(1), {
      sipaFactory: OLD_FACTORY,
      forwardingTable: OLD_TABLE,
      implementation: OLD_IMPL,
    })
    w.pay(earlier.address, ONE)

    await w.pass({ scan, claim: { tuple: REPLACED } })

    expect(await w.get(sipa.address)).toMatchObject({ phase: "claimed" })
    expect(await w.get(earlier.address)).toBeUndefined()
  })
})
