/**
 * Which pot sends carry the account's signature. Only a signed pot call (fund, pay, close, sweep,
 * cancel) may reach `authorizeSponsoredBatch`, and only from a tap; credits and pushes go out with no
 * account call. Everything below the dispatch is stubbed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"

const POT = AztecAddress.fromBigIntUnsafe(33n)
const USER = AztecAddress.fromBigIntUnsafe(11n)
const FPC = AztecAddress.fromBigIntUnsafe(55n)

const { createAuthWit, plainPayloads, teeOps } = vi.hoisted(() => ({
  createAuthWit: vi.fn(async () => ({ __fake: "authwit" })),
  plainPayloads: [] as { kind: string; opts: Record<string, unknown> }[],
  teeOps: [] as Record<string, unknown>[],
}))

// The real guard, then the signer; the account call is a stand-in.
vi.mock("../../../src/services/claimFpc/claimSponsor.js", async (importActual) => {
  const actual = await importActual<typeof import("../../../src/services/claimFpc/claimSponsor.js")>()
  return {
    ...actual,
    chainInfoFields: vi.fn(async () => ({ chainId: new Fr(31337n), version: new Fr(1n) })),
    contractClassWitness: vi.fn(async () => ({ __fake: "potWitness" })),
    registerSponsorFpc: vi.fn(async () => ({ __fake: "fpcArtifact" })),
    authorizeSponsoredBatch: vi.fn(
      async (...args: Parameters<typeof actual.authorizeSponsoredBatch>) => {
        actual.assertUserTap(args[7])
        return {
          accountCall: { call: { __fake: "accountCall" }, classWitness: {} },
          intentHashes: args[5],
          combinedAuthWitness: await args[4].createAuthWit(Fr.ZERO),
        }
      },
    ),
  }
})

vi.mock("../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/feePaymentMethod/claimFpc/claimSponsoredCall.js")>()),
  buildClaimSponsorPayload: vi.fn(async (opts: Record<string, unknown>) => {
    plainPayloads.push({ kind: "sponsor", opts })
    return { __fake: "payload" }
  }),
  buildClaimSubscribePayload: vi.fn(async (opts: Record<string, unknown>) => {
    plainPayloads.push({ kind: "subscribe", opts })
    return { __fake: "payload" }
  }),
}))

vi.mock("../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/feePaymentMethod/claimFpc/gas/claimFpcBatchGas.js")>()),
  claimFpcSponsoredFee: vi.fn(() => ({ __fake: "fee" })),
}))

vi.mock("../../../src/services/tee/sponsoredTeeOperation.js", () => ({
  buildSponsoredTeeOperation: vi.fn(async (_ctx: unknown, args: Record<string, unknown>) => {
    teeOps.push(args)
    return { payload: { __fake: "teePayload" }, sendOpts: { additionalScopes: [] } }
  }),
}))

vi.mock("@aztec-labs/aztec.js/authorization", () => ({
  computeAuthWitMessageHash: vi.fn(async () => Fr.fromString("0xa11ce")),
}))

import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"
import { NeedsUserTap } from "../../../src/services/claimFpc/claimSponsor.js"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { newPotProposal } from "../../../src/services/paylink/pot/potSigning.js"
import type { PotArrival } from "../../../src/services/paylink/pot/potArrivals.js"

const call = (name: string) => ({
  __fake: name,
  request: async () => ({ calls: [{ __fake: name }] }),
})

function makeService() {
  const account = Object.assign(Object.create(ObsidionAccount.prototype) as ObsidionAccount, {
    getAddress: () => USER,
    getAuthProvider: () => ({ createAuthWit }),
    makeSpendMetadataResolver: vi.fn(async () => async () => ({} as never)),
  })
  const sends: string[] = []
  const sendTx = vi.fn(async (payload: { __fake: string }) => {
    sends.push(payload.__fake)
    return { receipt: { txHash: { toString: () => `0x${sends.length}` } } }
  })
  const wallet = { node: {}, sendTx, pxe: {} }
  const tokenService = { getTokenContract: vi.fn(async () => ({ methods: {} })) }
  const service = new PaylinkService(
    wallet as never,
    account,
    tokenService as never,
    {} as never,
    undefined,
    { __fake: "teeSigner" } as never,
  )
  const contract = {
    address: POT,
    methods: {
      credit: vi.fn(() => call("credit")),
      push: vi.fn(() => call("push")),
    },
  }
  const pot = { contract, instance: { address: POT }, paylinkKeys: { __fake: "keys" } }
  const stub = service as unknown as Record<string, unknown>
  stub.splitSaves = () => true
  stub.splitRosterOf = () => ({ members: [USER, USER, USER], signerPubkeys: [] })
  stub.splitRosterArgs = () => []
  stub.reconstructSplitContract = async () => pot
  stub.readSplitSlots = async () => ({ totals: [0n, 0n, 0n], closed: [false, false, false] })
  stub.creditedSplitArrivals = async (_p: unknown, arrivals: PotArrival[]) =>
    arrivals.map(() => false)
  stub.potTokenOverride = async () => undefined
  return { service, stub, sends, sendTx, pot }
}

const sponsor = {
  railId: 0,
  fpcAddress: FPC,
  fpcArtifact: {} as never,
  policy: {} as never,
  gate: 0 as never,
}
const params = {} as never
const arrivals = (n: number): PotArrival[] =>
  Array.from({ length: n }, (_, i) => ({ memberIndex: i % 3, leafIndex: BigInt(i), amount: 5n }))

describe("pot sends", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    plainPayloads.length = 0
    teeOps.length = 0
  })

  it("credits with no account call, and only the first tx subscribes", async () => {
    const { service, sendTx } = makeService()
    const hashes = await service.creditSplitArrivals(params, arrivals(5), {
      sponsor: { ...sponsor, subscribe: { gate: { __fake: "gate" } as never } },
    })
    expect(hashes).toHaveLength(2)
    expect(sendTx).toHaveBeenCalledTimes(2)
    expect(plainPayloads.map((p) => p.kind)).toEqual(["subscribe", "sponsor"])
    for (const { opts } of plainPayloads) {
      expect(opts.innerCalls).toEqual([{ __fake: "credit" }])
      expect(opts.intentHashes).toBeUndefined()
      expect(opts.combinedAuthWitness).toBeUndefined()
    }
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("pushes with no account call", async () => {
    const { service, stub } = makeService()
    stub.readSplitSlots = async () => ({ totals: [7n, 0n, 0n], closed: [true, false, false] })
    await service.pushSponsoredSplitSlots(params, [0], sponsor)
    expect(teeOps).toHaveLength(1)
    expect(teeOps[0]!.accountCall).toBeUndefined()
    expect(teeOps[0]!.combinedAuthWitness).toBeUndefined()
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("pays a saving slot with no ticket as zk-sUSDS, after crediting its arrivals, unsigned", async () => {
    const { service, stub, sendTx, pot } = makeService()
    stub.readSplitSlots = async () =>
      sendTx.mock.calls.length < 2
        ? { totals: [7n, 0n, 0n], closed: [true, false, false] }
        : { totals: [0n, 0n, 0n], closed: [true, false, false] }
    const hashes = await service.pushSplitCredits(params, {
      sponsor,
      outflow: {} as never,
      tickets: () => undefined,
      arrivals: arrivals(1),
    })
    expect(hashes).toHaveLength(2)
    expect(plainPayloads[0]!.opts.innerCalls).toEqual([{ __fake: "credit" }])
    const pushArgs = (pot.contract.methods.push as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect((pushArgs[0] as boolean[]).slice(0, 3)).toEqual([true, false, false])
    expect(teeOps[0]!.accountCall).toBeUndefined()
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  it("pays a ticketed slot to its ticket and a ticketless one as zk-sUSDS, unsigned", async () => {
    const { service, stub, pot } = makeService()
    const left = [7n, 7n, 0n]
    stub.readSplitSlots = async () => ({ totals: [...left], closed: [true, true, false] })
    const pushOut = vi.fn(async (_p: unknown, slot: number) => {
      left[slot] = 0n
      return "0xout"
    })
    stub.pushOutSplitSlot = pushOut
    ;(pot.contract.methods.push as ReturnType<typeof vi.fn>).mockImplementation(() => {
      left[1] = 0n
      return call("push")
    })
    const ticket = { minOut: 1n }
    const hashes = await service.pushSplitCredits(params, {
      sponsor,
      outflow: {} as never,
      tickets: (slot) => (slot === 0 ? (ticket as never) : undefined),
    })
    expect(hashes).toEqual(["0xout", expect.any(String)])
    expect(pushOut.mock.calls.map((c) => c[1])).toEqual([0])
    const pushArgs = (pot.contract.methods.push as ReturnType<typeof vi.fn>).mock.calls[0]!
    expect((pushArgs[0] as boolean[]).slice(0, 3)).toEqual([false, true, false])
    expect(createAuthWit).not.toHaveBeenCalled()
  })

  describe("running a proposal", () => {
    const close = () =>
      newPotProposal("close", 3, { shares: [5n, 5n, 0n], slotsTotal: 10n, credits: arrivals(2) })
    const runOf = (pot: ReturnType<typeof makeService>["pot"]) => async () => ({
      pot,
      interaction: call("close"),
      spends: false,
      credits: true,
    })

    it("refuses a run not started by a tap, before anything is signed or sent", async () => {
      const { service, stub, sendTx, pot } = makeService()
      stub.buildPotRun = runOf(pot)
      await expect(
        service.executeSponsoredPotProposal(params, close(), [], sponsor, { origin: "background" }),
      ).rejects.toBeInstanceOf(NeedsUserTap)
      expect(createAuthWit).not.toHaveBeenCalled()
      expect(sendTx).not.toHaveBeenCalled()
    })

    it("folds its credits into the signed batch under one signature", async () => {
      const { service, stub, sendTx, pot } = makeService()
      stub.buildPotRun = runOf(pot)
      stub.pushSplitCredits = vi.fn(async () => ["0xpush"])
      const run = await service.executeSponsoredPotProposal(params, close(), [], sponsor)
      expect(createAuthWit).toHaveBeenCalledTimes(1)
      expect(sendTx).toHaveBeenCalledTimes(1)
      expect(run.creditTxHashes).toEqual([])
      expect(plainPayloads[0]!.opts.innerCalls).toEqual([
        { __fake: "accountCall" },
        { __fake: "credit" },
        { __fake: "close" },
      ])
      expect(await run.followUps).toEqual({ txHashes: ["0xpush"] })
      expect(createAuthWit).toHaveBeenCalledTimes(1)
    })

    it("signs first, then sends credits that do not fit ahead of the run", async () => {
      const { service, stub, sends, pot } = makeService()
      stub.buildPotRun = runOf(pot)
      stub.pushSplitCredits = vi.fn(async () => [])
      const order: string[] = []
      createAuthWit.mockImplementationOnce(async () => {
        order.push(`signed after ${sends.length} sends`)
        return { __fake: "authwit" }
      })
      const proposal = { ...close(), credits: arrivals(6) }
      const run = await service.executeSponsoredPotProposal(params, proposal, [], sponsor)
      expect(order).toEqual(["signed after 0 sends"])
      expect(run.creditTxHashes).toHaveLength(2)
      expect(plainPayloads.map((p) => (p.opts.innerCalls as unknown[]).length)).toEqual([1, 1, 2])
      expect(createAuthWit).toHaveBeenCalledTimes(1)
    })

    it("skips arrivals already credited", async () => {
      const { service, stub, pot } = makeService()
      stub.buildPotRun = runOf(pot)
      stub.pushSplitCredits = vi.fn(async () => [])
      stub.creditedSplitArrivals = async () => [true, true]
      await service.executeSponsoredPotProposal(params, close(), [], sponsor)
      expect(plainPayloads[0]!.opts.innerCalls).toEqual([
        { __fake: "accountCall" },
        { __fake: "close" },
      ])
    })

    it("credits a pay only until each debited slot covers its debit", async () => {
      const { service, stub, pot } = makeService()
      stub.buildPotRun = async () => ({
        pot,
        interaction: call("pay"),
        spends: false,
        credits: false,
      })
      stub.readSplitSlots = async () => ({ totals: [3n, 0n, 0n], closed: [false, false, false] })
      const pay = newPotProposal("pay", 3, { debits: [7n, 0n, 0n] })
      const parked: PotArrival[] = [
        { memberIndex: 0, leafIndex: 1n, amount: 5n },
        { memberIndex: 0, leafIndex: 2n, amount: 5n },
        { memberIndex: 1, leafIndex: 3n, amount: 5n },
      ]
      const run = await service.executeSponsoredPotProposal(params, pay, [], sponsor, {
        arrivals: parked,
      })
      const creditArgs = (pot.contract.methods.credit as ReturnType<typeof vi.fn>).mock.calls[0]!
      expect(creditArgs[0]).toEqual([0, 0, 0, 0])
      expect(creditArgs[2]).toEqual([5n, 0n, 0n, 0n])
      expect(await run.followUps).toEqual({ txHashes: [] })
    })
  })
})
