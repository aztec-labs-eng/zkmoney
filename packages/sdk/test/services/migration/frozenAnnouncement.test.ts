// The lone announcement of a refunded batch whose carrier never landed, and when a run completes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  MAX_MIGRATION_ANNOUNCEMENTS,
  MAX_MIGRATION_RESENDS,
} from "../../../src/services/migration/FrozenMetadataMigrationSource.js"
import { MigrationHaltedError } from "../../../src/services/migration/metadataMigration.js"
import { AMOUNT, addr, frozenSourceFixture, refundCall } from "./frozenSourceFixture.js"
import {
  CHECKPOINTED,
  DEADLINE,
  DROPPED,
  NOW_MS,
  PENDING,
  PROPOSED,
  txHash,
  type Receipt,
} from "./migrationRailFixture.js"

const CARRIER = txHash(1)
const ANNOUNCEMENT = txHash(2)
const ID = "n300000"

/** A source with one sent batch whose carrier the network dropped, and whose refund ran on L1. */
async function fixture() {
  const f = await frozenSourceFixture([], 2)
  f.saved.set("remaining-0", await f.batch(300_000, { broadcastTx: CARRIER }))
  f.chain.receipts.set(CARRIER, DROPPED)
  f.held.refunded.add(ID)
  return { ...f, receipts: f.chain.receipts, first: () => f.saved.get("remaining-0")! }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW_MS })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("a refunded batch whose carrier never landed", () => {
  it("is announced alone, and its carrier is not sent again", async () => {
    const f = await fixture()

    await f.source.reconcileRemaining()

    expect(f.first()).toMatchObject({
      refunded: true,
      broadcastTx: CARRIER,
      announcementTx: ANNOUNCEMENT,
      announcements: 1,
    })
    expect(f.first().resends).toBeUndefined()
    // The transaction asks no relayer for anything.
    expect(f.chain.sent.map((sent) => sent.charge)).toEqual([0n])
  })

  it.each<[string, Receipt, number]>([
    ["waits for one not yet included", PENDING, 1],
    ["waits for one in a proposed block", PROPOSED, 1],
    ["sends another once one is dropped", DROPPED, 2],
  ])("%s", async (_, receipt, announcements) => {
    const f = await fixture()
    await f.source.reconcileRemaining()
    f.receipts.set(ANNOUNCEMENT, receipt)

    await f.source.reconcileRemaining()

    expect(f.first().announcements).toBe(announcements)
  })

  it("stops for the user once every announcement was dropped", async () => {
    const f = await fixture()
    for (let sent = 1; sent <= MAX_MIGRATION_ANNOUNCEMENTS; sent++) {
      await f.source.reconcileRemaining()
      f.receipts.set(f.first().announcementTx!, DROPPED)
    }

    await expect(f.source.reconcileRemaining()).rejects.toBeInstanceOf(MigrationHaltedError)

    expect(f.first().announcements).toBe(MAX_MIGRATION_ANNOUNCEMENTS)
  })

  it("is not announced while its refund has not run", async () => {
    const f = await fixture()
    f.held.refunded.clear()
    // Its refund has no ask left, so it is not asked again either.
    f.saved.set("remaining-0", {
      ...f.first(),
      call: refundCall([ID]),
      relay: { requestId: `0x${"01".repeat(32)}`, deadline: DEADLINE, attempt: 0 },
      resends: MAX_MIGRATION_RESENDS,
    })

    await expect(f.source.reconcileRemaining()).rejects.toBeInstanceOf(MigrationHaltedError)

    expect(f.first().announcementTx).toBeUndefined()
    expect(f.chain.sent).toEqual([])
  })

  it("holds the next batch's send while its announcement is not yet included", async () => {
    const f = await fixture()
    await f.source.reconcileRemaining()
    f.receipts.set(ANNOUNCEMENT, PENDING)
    f.held.candidates = [{ id: "n300001", amount: String(AMOUNT), kind: "frozen-deposit" }]
    f.saved.set("remaining-1", await f.batch(300_001, { approved: true }))

    await f.source.recoverRemaining()
    expect(f.saved.get("remaining-1")!.broadcastTx).toBeUndefined()

    f.receipts.set(ANNOUNCEMENT, PROPOSED)
    await f.source.recoverRemaining()
    expect(f.saved.get("remaining-1")!.broadcastTx).toBe(txHash(3))
  })
})

describe("a run's completion", () => {
  it("observes a sent batch across redeployment without rebinding or sending it", async () => {
    const f = await fixture()
    const sent = { ...f.first(), binding: "retired deployment" }
    f.saved.set("remaining-0", sent)
    f.held.claimed = AMOUNT - 1n
    f.receipts.set(CARRIER, CHECKPOINTED)
    await expect(f.source.observeSubmitted(true)).resolves.toBe("waiting")
    f.held.claimed = AMOUNT
    await expect(f.source.observeSubmitted(true)).resolves.toBe("complete")
    expect(f.first()).toMatchObject({ ...sent, received: true, announced: true })
  })

  it("repairs only a refunded batch's missing announcement, on the host's send gate", async () => {
    const f = await fixture()
    const sent = { ...f.first(), binding: "retired deployment" }
    f.saved.set("remaining-0", sent)
    await expect(f.source.observeSubmitted(true)).resolves.toBe("repair")
    const hashes: string[] = []
    await f.source.repairSubmitted(undefined, (step) =>
      step("repair", async (hash) => {
        hashes.push(hash)
      }),
    )
    expect(hashes).toEqual([ANNOUNCEMENT])
    expect(f.first()).toMatchObject({ broadcastTx: CARRIER, announcementTx: ANNOUNCEMENT })
  })

  it("waits for a late refund whose carrier landed and that saved no call", async () => {
    const f = await fixture()
    f.held.refunded.clear()
    f.receipts.set(CARRIER, CHECKPOINTED)
    f.saved.set("remaining-0", { ...f.first(), sentAt: 0 })
    await expect(f.source.observeSubmitted(true)).resolves.toBe("waiting")
  })

  it("does not prove an ambiguous refund again when it saved no exact call", async () => {
    const f = await fixture()
    f.held.refunded.clear()
    await expect(f.source.observeSubmitted(true)).resolves.toBe("unknown")
    await f.source.repairSubmitted()
    expect(f.first().broadcastTx).toBe(CARRIER)
    expect(f.held.proven).toEqual([])
  })

  it.each([true, false])(
    "repairs the saved carrier only on its own route: %s",
    async (sameRoute) => {
      const f = await fixture()
      f.held.refunded.clear()
      const call = refundCall([ID])
      const sent = f.first()
      f.saved.set("remaining-0", {
        ...sent,
        call,
        direct: { ...sent.direct!, ...(sameRoute ? {} : { executor: addr("ff") }) },
      })
      await expect(f.source.observeSubmitted(true)).resolves.toBe(sameRoute ? "repair" : "unknown")
      await f.source.repairSubmitted()
      expect(f.first()).toMatchObject({ call, broadcastTx: sameRoute ? txHash(2) : CARRIER })
      expect(f.held.proven).toEqual([])
    },
  )

  it("does not spend sponsorship when the missing announcement lands while waiting for the send gate", async () => {
    const f = await fixture()
    await f.source.repairSubmitted(undefined, (step) => {
      f.receipts.set(CARRIER, CHECKPOINTED)
      return step()
    })
    expect(f.first()).toMatchObject({ broadcastTx: CARRIER, announced: true })
    expect(f.first().announcementTx).toBeUndefined()
    expect(f.chain.sent).toEqual([])
  })

  it("replans an unsubmitted batch only after the submitted batch has settled", async () => {
    const f = await fixture()
    const unsent = await f.batch(300_001)
    f.saved.set("remaining-1", unsent)
    f.receipts.set(CARRIER, CHECKPOINTED)
    await expect(f.source.observeSubmitted(true)).resolves.toBe("waiting")
    f.held.claimed = AMOUNT
    await expect(f.source.observeSubmitted(true)).resolves.toBe("replan")
    expect(f.saved.get("remaining-1")).toEqual(unsent)
  })

  it("preserves a possible send with no carrier hash, even beside a fully settled batch", async () => {
    const f = await fixture()
    f.held.claimed = AMOUNT
    f.receipts.set(CARRIER, CHECKPOINTED)
    f.saved.set("remaining-1", await f.batch(300_001, { sentAt: 1 }))
    await expect(f.source.observeSubmitted(true)).resolves.toBe("unknown")
    expect(f.saved.get("remaining-1")?.abandoned).toBeUndefined()
    f.saved.clear()
    await expect(f.source.observeSubmitted(true)).resolves.toBe("unknown")
  })

  it("resolves a missing carrier only with full credit and a confirmed announcement", async () => {
    const f = await fixture()
    f.saved.set("remaining-0", {
      ...f.first(),
      broadcastTx: undefined,
      announcementTx: ANNOUNCEMENT,
    })
    f.receipts.set(ANNOUNCEMENT, CHECKPOINTED)
    await expect(f.source.observeSubmitted(true)).resolves.toBe("unknown")
    f.held.claimed = AMOUNT
    await expect(f.source.observeSubmitted(true)).resolves.toBe("complete")
  })

  it.each<[string, Receipt, Receipt | undefined, boolean]>([
    ["a carrier on L1", CHECKPOINTED, undefined, true],
    ["a carrier in a proposed block", PROPOSED, undefined, false],
    ["a dropped carrier", DROPPED, undefined, false],
    ["a dropped carrier and an announcement in a proposed block", DROPPED, PROPOSED, false],
    ["a dropped carrier and an announcement on L1", DROPPED, CHECKPOINTED, true],
  ])("with %s", async (_, carrier, announcement, complete) => {
    const f = await fixture()
    f.held.claimed = AMOUNT
    f.receipts.set(CARRIER, carrier)
    if (announcement) {
      f.saved.set("remaining-0", { ...f.first(), announcementTx: ANNOUNCEMENT })
      f.receipts.set(ANNOUNCEMENT, announcement)
    }

    expect(await f.source.remainingComplete()).toBe(complete)
    expect(!!f.first().announced).toBe(complete)
  })
})
