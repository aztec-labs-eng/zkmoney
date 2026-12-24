// @vitest-environment node
/**
 * A deposit event's plain and verified address on one token: the plain one always gets a record, the
 * verified one once it is used, and both credit the one balance.
 */
import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import { arrivingFunds } from "../../../src/engine/feed/activityFeed"
import {
  DAI,
  FEE,
  L2_TOKEN,
  PORTAL,
  pipelineWorld,
  REGISTRATION_IMPL,
  salt,
  TABLE,
  VERIFIED,
  VERIFIED_FACTORY,
  VERIFIED_SIPA,
} from "./world"

const ONE = 10n ** 18n
const REGISTRATION_HASH = `0x${"77".repeat(32)}` as Hex

/** A world with verified deposits on, and the plain and verified address of salt `n`'s event. */
async function announcedPair(n = 1) {
  const w = await pipelineWorld(undefined, VERIFIED)
  const verified = await w.announced(n, VERIFIED_SIPA)
  const plain = await w.derive(salt(n))
  return { w, plain, verified }
}

const claimedAmounts = (w: Awaited<ReturnType<typeof pipelineWorld>>) =>
  w.l2.claims
    .map(({ l2Token, amount }) => [l2Token, amount])
    .sort((a, b) => (a[1]! < b[1]! ? -1 : 1))

describe("verified deposits on one token", () => {
  it("finds a funded plain deposit and files no verified record", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(plain.address, ONE)
    w.sweep(plain, 7n)

    const { scanned, claimed } = await w.pass()

    expect(scanned).toMatchObject({ discovered: 1, complete: true })
    expect(claimed).toMatchObject({ claimed: 1, complete: true })
    expect((await w.get(plain.address))?.verified).toBeUndefined()
    expect(await w.get(verified.address)).toBeUndefined()
    expect(await w.records()).toHaveLength(1)
  })

  it.each(["plain", "verified"] as const)(
    "reads both addresses from the cursor on once the %s one is claimed",
    async (funded) => {
      const pair = await announcedPair()
      const { w } = pair
      w.pay(pair[funded].address, ONE)
      w.sweep(pair[funded], 7n)
      await w.pass()
      const read = w.l1.calls.length
      w.l1.head += 10n

      await w.scan()

      const ranges = w.l1.calls.slice(read).flatMap((c) => (c.range ? [c.range] : []))
      expect(ranges).not.toEqual([])
      expect(ranges.every(([from]) => from > w.l1.head - 1_000n)).toBe(true)
    },
  )

  it("finds and claims a funded verified address beside its empty plain one", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(verified.address, ONE)
    w.sweep(verified, 7n)

    const { scanned, claimed } = await w.pass()

    expect(scanned).toMatchObject({ discovered: 2, complete: true })
    expect(claimed).toMatchObject({ claimed: 1, complete: true })
    expect(await w.get(verified.address)).toMatchObject({
      phase: "claimed",
      verified: { authorizations: [] },
      origin: { protocol: "factory", sipaFactory: VERIFIED_FACTORY, forwardingTable: TABLE },
    })
    expect(await w.get(plain.address)).toMatchObject({ replayed: true, amountAtomic: "0" })
    expect(w.l2.claims).toEqual([
      expect.objectContaining({ l2Token: L2_TOKEN, inboxIndex: 7n, amount: ONE - FEE }),
    ])
  })

  it("keeps the empty plain record on later passes, and reads them from the cursor", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(verified.address, ONE, DAI, w.l1.head - 1_010n)
    w.sweep(verified, 7n, { block: w.l1.head - 1_000n })
    await w.pass()
    const read = w.l1.calls.length

    for (let pass = 0; pass < 3; pass++) {
      w.l1.head += 10n
      await w.pass()
      expect(await w.get(plain.address)).toMatchObject({ replayed: true, amountAtomic: "0" })
    }

    const ranges = w.l1.calls.slice(read).flatMap((c) => (c.range ? [c.range] : []))
    expect(ranges).not.toEqual([])
    expect(ranges.every(([from]) => from > w.l1.head - 1_000n)).toBe(true)
  })

  it("claims a plain address paid long after its verified counterpart was", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(verified.address, ONE, DAI, w.l1.head - 1_010n)
    w.sweep(verified, 7n, { block: w.l1.head - 1_000n })
    await w.pass()
    w.l1.head += 1_000n
    await w.pass()

    w.pay(plain.address, 2n * ONE)
    w.sweep(plain, 8n)
    await w.pass()

    expect(await w.get(plain.address)).toMatchObject({ phase: "claimed" })
    expect(claimedAmounts(w)).toEqual([
      [L2_TOKEN, ONE - FEE],
      [L2_TOKEN, 2n * ONE - FEE],
    ])
  })

  it("claims a verified address funded after its event was scanned, and keeps the plain record", async () => {
    const { w, plain, verified } = await announcedPair()
    await w.scan()
    expect(await w.get(plain.address)).toMatchObject({ replayed: true, amountAtomic: "0" })
    expect(await w.get(verified.address)).toBeUndefined()

    w.l1.head += 100n
    w.pay(verified.address, ONE)
    w.sweep(verified, 7n)
    const { claimed } = await w.pass()

    expect(claimed).toMatchObject({ claimed: 1, complete: true })
    expect(await w.get(verified.address)).toMatchObject({
      phase: "claimed",
      verified: { authorizations: [] },
    })
    expect(await w.get(plain.address)).toMatchObject({ replayed: true, amountAtomic: "0" })
  })

  it("finds a verified deposit swept before the verified set came on", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(verified.address, ONE, undefined, w.l1.head - 600n)
    w.sweep(verified, 7n, { block: w.l1.head - 590n })
    await w.pass({ scan: { verified: undefined } })
    expect(await w.get(plain.address)).toMatchObject({ replayed: true })
    expect(await w.get(verified.address)).toBeUndefined()

    w.l1.head += 10n
    const { claimed } = await w.pass()

    expect(claimed).toMatchObject({ claimed: 1, complete: true })
    expect(await w.get(verified.address)).toMatchObject({
      phase: "claimed",
      verified: { authorizations: [] },
    })
  })

  it("files both addresses of one salt when both are funded, and claims both credits", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(plain.address, ONE)
    w.pay(verified.address, 2n * ONE)
    w.sweep(plain, 7n)
    w.sweep(verified, 8n)

    await w.pass()

    expect(await w.get(plain.address)).toMatchObject({ phase: "claimed" })
    expect(await w.get(verified.address)).toMatchObject({
      phase: "claimed",
      verified: { authorizations: [] },
    })
    expect(claimedAmounts(w)).toEqual([
      [L2_TOKEN, ONE - FEE],
      [L2_TOKEN, 2n * ONE - FEE],
    ])
  })

  it("claims every part of a verified deposit that a pass without events reads first", async () => {
    const { w, verified } = await announcedPair()
    await w.scan()
    w.l1.head += 1_000n
    const block = w.l1.head - 500n
    w.pay(verified.address, 3n * ONE + FEE, DAI, block - 10n)
    w.sweep(verified, 7n, { block, parts: [ONE, ONE, ONE] })

    await w.scan({ discover: false })
    expect(await w.get(verified.address)).toMatchObject({
      verified: { authorizations: [] },
      origin: { protocol: "factory", sipaFactory: VERIFIED_FACTORY },
    })
    await w.pass()

    expect(await w.get(verified.address)).toMatchObject({
      phase: "claimed",
      endTime: Number(w.l1.timeOf(block)) * 1000,
    })
    expect(w.l2.claims.map(({ inboxIndex, amount }) => [inboxIndex, amount])).toEqual([
      [7n, ONE],
      [8n, ONE],
      [9n, ONE],
    ])
  })

  it("keeps a funded plain record once its verified counterpart is used", async () => {
    const { w, plain, verified } = await announcedPair()
    w.pay(plain.address, ONE)
    w.sweep(plain, 7n)
    await w.pass()

    w.l1.head += 100n
    w.pay(verified.address, ONE)
    w.sweep(verified, 8n)
    await w.pass()

    expect(await w.get(plain.address)).toMatchObject({
      phase: "claimed",
      amountAtomic: "900000000000000000",
    })
    expect(await w.get(verified.address)).toMatchObject({ phase: "claimed" })
    expect(claimedAmounts(w)).toEqual([
      [L2_TOKEN, ONE - FEE],
      [L2_TOKEN, ONE - FEE],
    ])
  })

  it("completes a scan of a registration event under the registration factory alone", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, {
      intentHash: REGISTRATION_HASH,
      implementation: REGISTRATION_IMPL,
    })
    w.pay(sipa.address, ONE)
    w.sweep(sipa, 9n)

    const { scanned, claimed } = await w.pass()

    expect(scanned).toMatchObject({ discovered: 1, complete: true })
    expect(claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(sipa.address)).toMatchObject({ phase: "claimed", intent: "registration" })
    expect(await w.records()).toHaveLength(1)
  })

  it("credits Main's balance with a plain and a verified deposit of one token", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const plain = await w.announced(1)
    const verified = await w.announced(2, VERIFIED_SIPA)
    w.pay(plain.address, ONE)
    w.pay(verified.address, 2n * ONE)
    w.sweep(plain, 7n)
    w.sweep(verified, 8n)

    await w.scan()
    const arriving = arrivingFunds({ deposits: await w.records(), burns: [], moves: [], rows: [] })
    expect(arriving.main).toBe(3n * ONE - 2n * FEE)

    await w.pass()
    expect(claimedAmounts(w)).toEqual([
      [L2_TOKEN, ONE - FEE],
      [L2_TOKEN, 2n * ONE - FEE],
    ])
  })

  it("waits for the sweep of a verified funding above one portal cap and within its limit, then claims each part", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    w.l1.caps.set(PORTAL.toLowerCase(), ONE)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    w.pay(sipa.address, 3n * ONE)

    const { scanned } = await w.pass()
    expect(scanned.recoverable).toBe(0)
    expect((await w.get(sipa.address))?.phase).toBe("sweeping")

    w.sweep(sipa, 7n, { parts: [ONE, ONE, ONE - FEE] })
    await w.pass()
    await w.pass()

    expect((await w.get(sipa.address))?.phase).toBe("claimed")
    expect(
      w.l2.claims.map(({ l2Token, inboxIndex, amount }) => [l2Token, inboxIndex, amount]),
    ).toEqual([
      [L2_TOKEN, 7n, ONE],
      [L2_TOKEN, 8n, ONE],
      [L2_TOKEN, 9n, ONE - FEE],
    ])
  })

  it("waits for the sweep of a verified funding above its authorization's amount and within its tier's limit", async () => {
    const w = await pipelineWorld(undefined, VERIFIED)
    const sipa = await w.announced(1, VERIFIED_SIPA)
    await w.saved(sipa, { verified: { authorizations: [] } })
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
    w.sweep(sipa, 7n, { block: w.l1.head - 1_000n })
    await w.pass()
    expect((await w.get(sipa.address))?.phase).toBe("claimed")

    w.l1.head += 10n
    w.pay(sipa.address, 2n * ONE, DAI, w.l1.head - 5n)
    await w.pass()
    expect((await w.get(sipa.address))?.phase).toBe("sweeping")
    w.l1.head += 10n
    w.sweep(sipa, 9n, { block: w.l1.head - 5n })
    await w.pass()

    expect((await w.get(sipa.address))?.phase).toBe("claimed")
    expect(
      w.l2.claims.map(({ l2Token, inboxIndex, amount }) => [l2Token, inboxIndex, amount]),
    ).toEqual([
      [L2_TOKEN, 7n, ONE - FEE],
      [L2_TOKEN, 9n, 2n * ONE - FEE],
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

  it("holds a verified funding to its limit when the limit is above the portal's cap", async () => {
    const limit = 20n * ONE
    const w = await pipelineWorld(undefined, { ...VERIFIED, depositLimit: limit })
    w.l1.caps.set(PORTAL.toLowerCase(), ONE)
    const within = await w.announced(1, VERIFIED_SIPA)
    const above = await w.announced(2, VERIFIED_SIPA)
    w.pay(within.address, limit + FEE)
    w.pay(above.address, limit + FEE + 1n)

    const scanned = await w.scan()

    expect(scanned.recoverable).toBe(1)
    expect((await w.get(within.address))?.phase).toBe("sweeping")
    expect((await w.get(above.address))?.phase).toBe("recoverable")
  })
})
