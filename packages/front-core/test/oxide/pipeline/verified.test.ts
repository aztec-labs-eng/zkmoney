// @vitest-environment node
/** The verified table beside the plain one on the same L1 token: found, swept and claimed on its own. */
import { describe, expect, it } from "vitest"
import { arrivingFunds } from "../../../src/engine/feed/activityFeed"
import {
  DAI,
  DAI_ROW,
  FEE,
  L2_TOKEN,
  pipelineWorld,
  VERIFIED,
  VERIFIED_FACTORY,
  VERIFIED_L2_TOKEN,
  VERIFIED_PORTAL,
  VERIFIED_ROW,
  VERIFIED_SIPA,
  VERIFIED_TABLE,
} from "./world"

const ONE = 10n ** 18n

describe("verified deposits", () => {
  it("finds a funded verified address on an empty database and claims it on the verified token", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n, { row: VERIFIED_ROW })

    const { scanned, claimed } = await w.pass()

    expect(scanned).toMatchObject({ discovered: 1, complete: true })
    expect(claimed).toMatchObject({ claimed: 1, complete: true })
    expect(await w.get(sipa.address)).toMatchObject({
      phase: "claimed",
      verified: { authorizations: [] },
      origin: {
        protocol: "factory",
        sipaFactory: VERIFIED_FACTORY,
        forwardingTable: VERIFIED_TABLE,
      },
    })
    expect(w.l2.claims).toEqual([
      expect.objectContaining({ l2Token: VERIFIED_L2_TOKEN, inboxIndex: 7n, amount: ONE - FEE }),
    ])
  })

  it("lands a plain and a verified deposit of one token in their own accounts and tokens", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const plain = await w.announced(1)
    const verified = await w.announced(2, VERIFIED_SIPA)
    w.pay(plain.address, ONE)
    w.pay(verified.address, 2n * ONE)
    w.sweep(plain, 7n, { row: DAI_ROW })
    w.sweep(verified, 8n, { row: VERIFIED_ROW })

    await w.scan()
    const arriving = arrivingFunds({ deposits: await w.records(), burns: [], moves: [], rows: [] })
    expect([arriving.main, arriving.verified]).toEqual([ONE - FEE, 2n * ONE - FEE])

    await w.pass()
    expect(w.l2.claims.map(({ l2Token, amount }) => [l2Token, amount])).toEqual([
      [L2_TOKEN, ONE - FEE],
      [VERIFIED_L2_TOKEN, 2n * ONE - FEE],
    ])
    expect((await w.get(plain.address))?.verified).toBeUndefined()
  })

  it("records a verified sweep in two parts once and claims both parts on the verified token", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, 2n * ONE)
    w.sweep(sipa, 7n, { row: VERIFIED_ROW, parts: [ONE - FEE, ONE] })

    await w.pass()
    await w.pass()

    const record = (await w.get(sipa.address))!
    expect(record.phase).toBe("claimed")
    expect(record.sweeps!.map((s) => [s.inboxIndex, s.grossAmount, s.fee])).toEqual([
      ["7", undefined, "0"],
      ["8", (2n * ONE).toString(), FEE.toString()],
    ])
    expect(w.l2.claims.map(({ l2Token, inboxIndex }) => [l2Token, inboxIndex])).toEqual([
      [VERIFIED_L2_TOKEN, 7n],
      [VERIFIED_L2_TOKEN, 8n],
    ])
  })

  it("waits for the sweep of a verified funding above one portal cap and within its limit, then claims each part", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    w.l1.caps.set(VERIFIED_PORTAL.toLowerCase(), ONE)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, 3n * ONE)

    const { scanned } = await w.pass()
    expect(scanned.recoverable).toBe(0)
    expect((await w.get(sipa.address))?.phase).toBe("sweeping")

    w.sweep(sipa, 7n, { row: VERIFIED_ROW, parts: [ONE, ONE, ONE - FEE] })
    await w.pass()
    await w.pass()

    expect((await w.get(sipa.address))?.phase).toBe("claimed")
    expect(
      w.l2.claims.map(({ l2Token, inboxIndex, amount }) => [l2Token, inboxIndex, amount]),
    ).toEqual([
      [VERIFIED_L2_TOKEN, 7n, ONE],
      [VERIFIED_L2_TOKEN, 8n, ONE],
      [VERIFIED_L2_TOKEN, 9n, ONE - FEE],
    ])
  })

  it("waits for the sweep of a verified funding above its authorization's amount and within its tier's limit", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    await w.scan()
    await w.store.apply(sipa.address, {
      type: "verifiedAuthorizing",
      authorization: {
        operationId: "authorize_1",
        deadline: Math.floor(Date.now() / 1000) + 86_400,
        maxAmount: ONE.toString(),
      },
    })
    expect((await w.get(sipa.address))?.verified?.authorizations).toHaveLength(1)
    w.pay(sipa.address, 3n * ONE)

    const scanned = await w.scan()

    expect(scanned.recoverable).toBe(0)
    expect((await w.get(sipa.address))?.phase).toBe("sweeping")
  })

  it("records and claims a second funding of a verified address after its first is claimed", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, ONE, DAI, w.l1.head - 1_010n)
    w.sweep(sipa, 7n, { row: VERIFIED_ROW, block: w.l1.head - 1_000n })
    await w.pass()
    expect((await w.get(sipa.address))?.phase).toBe("claimed")

    w.l1.head += 10n
    w.pay(sipa.address, 2n * ONE, DAI, w.l1.head - 5n)
    await w.pass()
    expect((await w.get(sipa.address))?.phase).toBe("sweeping")
    w.l1.head += 10n
    w.sweep(sipa, 9n, { row: VERIFIED_ROW, block: w.l1.head - 5n })
    await w.pass()

    expect((await w.get(sipa.address))?.phase).toBe("claimed")
    expect(
      w.l2.claims.map(({ l2Token, inboxIndex, amount }) => [l2Token, inboxIndex, amount]),
    ).toEqual([
      [VERIFIED_L2_TOKEN, 7n, ONE - FEE],
      [VERIFIED_L2_TOKEN, 9n, 2n * ONE - FEE],
    ])
  })

  it("leaves a verified funding above its limit to recovery", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, VERIFIED.depositLimit! + FEE + 1n)

    const scanned = await w.scan()

    expect(scanned.recoverable).toBe(1)
    expect((await w.get(sipa.address))?.phase).toBe("recoverable")
  })

  it("leaves a verified record alone while the verified set is off: no plain read or claim", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 7n, { row: VERIFIED_ROW })
    await w.scan()
    const swept = await w.get(sipa.address)
    for (const s of swept!.pendingSweeps!) w.l2.settle(s.messageKey)

    const { claimed } = await w.pass({
      scan: { verified: undefined },
      claim: { verified: undefined },
    })

    expect(claimed).toMatchObject({ claimed: 0, complete: true })
    expect(w.l2.claims).toEqual([])
    expect(await w.get(sipa.address)).toEqual(swept)
  })
})
