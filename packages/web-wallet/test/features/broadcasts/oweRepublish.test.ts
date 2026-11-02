/** A funded deposit address owed its broadcast again: the record's own, else one its record rebuilds. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeAbiParameters, getAddress, type Address, type Hex } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { buildDepositIntent } from "@obsidion/sdk"
import { OperationStore, broadcastJob } from "@obsidion/front-core"
import { getConfig } from "../../../src/config/env"
import { primeOxideTuple } from "../../../src/config/oxideTuple"
import { oweRepublish } from "../../../src/features/broadcasts/slotExecutor"
import { closeSession, session } from "../../../src/platform/session"
import { seedBootConfig } from "../../support/seedBootConfig"
import { openTestSession } from "../../support/session"
import { seedSipaDeposit } from "../../support/sipaDeposits"

const FACTORY = "0x00000000000000000000000000000000000000fa"
const TUPLE = {
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
  accountFactory: "0x00000000000000000000000000000000000000af",
  sipaFactory: FACTORY,
  token: "0x00000000000000000000000000000000000000d4",
  l2Token: `0x${"01".repeat(32)}`,
  rollupVersion: "7",
} as OxideEnvTuple
const IMPL = getAddress(`0x${"11".repeat(20)}`)
const COMMITMENT = `0x${"44".repeat(32)}` as Hex
/** The L2 block the new funds were seen at. */
const BLOCK = 40
const sipa = (n: number) => `0x${(0xf00 + n).toString(16).padStart(40, "0")}` as Address

/** A swept deposit address as a scan that found it records one: no slot, no broadcast. */
const recorded = (address: Address, sipaFactory = FACTORY) =>
  seedSipaDeposit({
    sipaAddress: address,
    phase: "sweeping",
    recipientL2Address: `0x${"0e".repeat(32)}`,
    messageSecret: `0x${"03".repeat(32)}`,
    recipientHash: COMMITMENT,
    recoveryAddress: "",
    origin: {
      protocol: "legacy-eoa",
      sipaFactory,
      implementation: IMPL,
      intentHash: buildDepositIntent({ implementation: IMPL, recipientCommitment: COMMITMENT })
        .intentHash,
      rollupVersion: "7",
      resweepable: true,
      recoveryAddress: getAddress(`0x${"55".repeat(20)}`),
    },
    l1ChainId: 31337,
    networkId: "0xnet",
    tokenAddress: TUPLE.token,
    amount: "5",
    tokenSymbol: "DAI",
    startTime: 1,
  } as never)

/** The L1 node, where the SIPA factory answers that the record's args deploy to `predicted`. */
function factoryPredicts(predicted: Address) {
  const calls: string[] = []
  // viem builds a `Request` before it fetches, and jsdom's `AbortSignal` fails Node's own.
  vi.stubGlobal("Request", class {})
  vi.stubGlobal("fetch", async (_url: unknown, init: { body: string }) => {
    const answer = (req: { id: number; method: string; params: [{ to: string }] }) => {
      calls.push(req.method)
      return req.method === "eth_call" && req.params[0].to.toLowerCase() === FACTORY
        ? {
            jsonrpc: "2.0",
            id: req.id,
            result: encodeAbiParameters([{ type: "address" }], [predicted]),
          }
        : { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: req.method } }
    }
    const body = JSON.parse(init.body)
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)))
  })
  return calls
}

const jobAt = (address: Address) => broadcastJob(session().sipaDeposits.view.get().records, address)

beforeEach(async () => {
  await seedBootConfig()
  primeOxideTuple(getConfig(), TUPLE)
  OperationStore.reset()
  openTestSession()
})

afterEach(() => {
  closeSession()
  vi.unstubAllGlobals()
})

describe("an address with no broadcast on this device", () => {
  it("owes a funded one its record rebuilds, landing only from the block the funds were seen at", async () => {
    await recorded(sipa(1))
    factoryPredicts(sipa(1))

    expect(await oweRepublish(session().sipaDeposits, sipa(1), BLOCK)).toBe(true)
    expect(jobAt(sipa(1))).toMatchObject({
      kind: "deposit",
      source: { type: "slot" },
      state: "queued",
      republishSince: BLOCK,
      fundedAt: expect.any(Number),
    })
  })

  it("owes nothing when the factory deploys the record's args to another address", async () => {
    await recorded(sipa(2))
    factoryPredicts(sipa(3))

    expect(await oweRepublish(session().sipaDeposits, sipa(2), BLOCK)).toBe(false)
    expect(jobAt(sipa(2))).toBeUndefined()
  })

  it("owes nothing for another deployment's factory, without asking L1", async () => {
    await recorded(sipa(4), "0x00000000000000000000000000000000000000f9")
    const calls = factoryPredicts(sipa(4))

    expect(await oweRepublish(session().sipaDeposits, sipa(4), BLOCK)).toBe(false)
    expect(jobAt(sipa(4))).toBeUndefined()
    expect(calls).toEqual([])
  })
})

describe("an address with a broadcast on its record", () => {
  it("reopens a landed one, landing only from the block the funds were seen at", async () => {
    await recorded(sipa(5))
    const { sipaDeposits } = session()
    await sipaDeposits.oweBroadcast(sipa(5), { kind: "deposit", source: { type: "slot" } })
    await sipaDeposits.apply(sipa(5), { type: "broadcastLanded" })
    const calls = factoryPredicts(sipa(5))

    expect(await oweRepublish(sipaDeposits, sipa(5), BLOCK)).toBe(true)
    expect(jobAt(sipa(5))).toMatchObject({ state: "queued", republishSince: BLOCK })
    expect(calls).toEqual([])
  })
})
