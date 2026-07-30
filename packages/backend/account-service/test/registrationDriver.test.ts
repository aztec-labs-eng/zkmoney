import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { buildUserOp } from "@oxide/l1-contracts"

import { createPool } from "../src/db/pool.js"
import { serializeUserOp } from "../src/services/userOp.js"
import { PgInflightStore } from "../src/stores/PgInflightStore.js"
import { RegistrationDriver, type DriverL1, type Fees, type SignedTx } from "../src/services/bundler/registration_driver.js"

const pool = createPool()
const store = new PgInflightStore(pool)

const ACCOUNT = ("0x" + "a1".repeat(20)) as Address
const BOOTSTRAP = ("0x" + "cd".repeat(20)) as Address
const NAME = ("0x" + "11".repeat(32)) as Hex
const OP_HASH = ("0x" + "22".repeat(32)) as Hex

const FLOOR: Fees = { maxFeePerGas: 2_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n }
const FEE_CAPS: Fees = { maxFeePerGas: 200_000_000_000n, maxPriorityFeePerGas: 20_000_000_000n }
const REPLACE_AFTER_SEC = 45

/** A full wire-shape op — the driver converts the journaled JSON back before signing. */
const wireOp = (initCode?: Hex): Record<string, unknown> =>
  serializeUserOp(
    buildUserOp({ sender: ACCOUNT, nonce: 0n, callData: "0x", initCode }),
  ) as unknown as Record<string, unknown>

let clock = 1_000_000_000

/** Fake L1 the driver drives against: mutable chain state the test advances by hand. */
function fakeL1() {
  const state = {
    code: new Map<string, Hex>(),
    receipts: new Map<Hex, { success: boolean }>(),
    userOpOk: new Map<Hex, boolean>(),
    pendingNonce: 0,
    floor: { ...FLOOR } as Fees,
  }
  const broadcasts: Hex[] = []
  const signed: SignedTx[] = []
  let n = 0
  const mk = (tag: string, fees: Fees): SignedTx => {
    n += 1
    const tx: SignedTx = {
      txHash: (`0x${tag}${String(n).padStart(62, "0")}`) as Hex,
      rawTx: (`0xraw${tag}${n}`) as Hex,
      fees,
    }
    signed.push(tx)
    return tx
  }
  const l1: DriverL1 = {
    currentFloor: async () => state.floor,
    pendingNonce: async () => state.pendingNonce,
    getCode: async (a) => state.code.get(a.toLowerCase()) ?? ("0x" as Hex),
    receipt: async (h) => state.receipts.get(h) ?? null,
    userOpSucceeded: async (h) => state.userOpOk.get(h) ?? false,
    signDeploy: async (_n, fees) => mk("de", fees),
    signBundle: async (_n, fees) => mk("bb", fees),
    signCancel: async (_n, fees) => mk("ca", fees),
    broadcast: async (raw) => {
      broadcasts.push(raw)
    },
  }
  return { l1, state, broadcasts, signed }
}

function makeDriver(
  l1: DriverL1,
  lease = { lost: false, acquire: async () => {}, release: async () => {} },
  gasGate: { isUnderCeiling: () => Promise<boolean> } | null = null,
) {
  const driver = new RegistrationDriver(
    store,
    lease,
    l1,
    { bumpPct: 25, feeCaps: FEE_CAPS, replaceAfterSec: REPLACE_AFTER_SEC },
    () => clock,
    gasGate,
  )
  return { driver, lease }
}

const deployRow = (over: { driveUntil?: number } = {}) =>
  store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: over.driveUntil ?? clock + 3600 })

const bundleRow = (over: { driveUntil?: number } = {}) =>
  store.insertSignupBundle({
    account: ACCOUNT,
    userOpHash: OP_HASH,
    opNonce: 0n,
    packedOp: wireOp(),
    nameHash: NAME,
    driveUntil: over.driveUntil ?? clock + 3600,
  })

const idOf = (r: { kind: string }): number => (r as { id: number }).id

beforeEach(async () => {
  clock = 1_000_000_000
  await pool.query("TRUNCATE inflight_ops RESTART IDENTITY")
})

afterAll(async () => {
  await pool.end()
})

describe("RegistrationDriver — deploy lifecycle", () => {
  it("submits an accepted deploy (journaling before broadcast) and closes mined once code exists", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow())

    await driver.driveOnce()

    let row = await store.get(id)
    expect(row?.status).toBe("submitted")
    expect(row?.l1Nonce).toBe(0n)
    // The send was journaled BEFORE the broadcast, and exactly one tx went out.
    expect(row?.sendRecords).toHaveLength(1)
    expect(row?.sendRecords[0].reason).toBe("original")
    expect(broadcasts).toEqual([row?.sendRecords[0].rawTx])

    // Chain wins: the account now has code -> terminal mined.
    state.code.set(ACCOUNT.toLowerCase(), "0x60")
    await driver.driveOnce()

    row = await store.get(id)
    expect(row?.status).toBe("mined")
    // Terminal redaction still applies through the driver's close.
    expect(row?.sendRecords[0].rawTx).toBeNull()
  })

  it("cancels a stuck deploy at drive_until and closes expired when the cancel mines", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow({ driveUntil: clock + 100 }))

    await driver.driveOnce() // submit
    const work = (await store.get(id))!.sendRecords[0]

    clock += 200 // past drive_until, still unmined
    await driver.driveOnce()

    let row = await store.get(id)
    expect(row?.status).toBe("cancelling")
    expect(row?.sendRecords).toHaveLength(2)
    const cancel = row!.sendRecords[1]
    expect(cancel.reason).toBe("cancel")
    // Cancel is bumped vs the prior pending send on BOTH fields (or the node rejects it).
    expect(BigInt(cancel.maxFeePerGas)).toBeGreaterThan(BigInt(work.maxFeePerGas))
    expect(BigInt(cancel.maxPriorityFeePerGas)).toBeGreaterThan(BigInt(work.maxPriorityFeePerGas))
    expect(broadcasts).toHaveLength(2)

    // The cancel wins the nonce -> expired.
    state.receipts.set(cancel.txHash, { success: true })
    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("expired")
  })

  it("closes mined (never expired) when the work send wins the nonce after a cancel was sent", async () => {
    const { l1, state } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow({ driveUntil: clock + 100 }))

    await driver.driveOnce()
    clock += 200
    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("cancelling")

    // The deploy actually landed — a registration that happened must not report expired.
    state.code.set(ACCOUNT.toLowerCase(), "0x60")
    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("mined")
  })
})

describe("RegistrationDriver — bundle sequencing + terminal classification", () => {
  it("holds a bundle in waiting_deploy until code exists, then submits and closes mined", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await bundleRow())

    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("waiting_deploy")
    expect(broadcasts).toHaveLength(0) // nothing submitted while the account has no code

    state.code.set(ACCOUNT.toLowerCase(), "0x60")
    await driver.driveOnce()

    const row = await store.get(id)
    expect(row?.status).toBe("submitted")
    expect(row?.sendRecords).toHaveLength(1)
    expect(broadcasts).toHaveLength(1)

    // handleOps mined and the UserOperationEvent reports success.
    const send = row!.sendRecords[0]
    state.receipts.set(send.txHash, { success: true })
    state.userOpOk.set(send.txHash, true)
    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("mined")
  })

  it("submits a self-creating (initCode) bundle immediately — it never waits for code", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    // Batched onboarding: the op carries initCode, so the EntryPoint creates the account itself.
    // No deploy row will ever land, so waiting on getCode would hang this row forever.
    const ins = await store.insertSignupBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: wireOp(`0x${"fa".repeat(30)}` as Hex),
      nameHash: NAME,
      driveUntil: clock + 3600,
    })
    const id = idOf(ins)

    await driver.driveOnce()

    const row = await store.get(id)
    expect(row?.status).toBe("submitted")
    expect(broadcasts).toHaveLength(1)
  })

  it("closes failed when the op mined but reverted in execution (sponsored, deposit burned)", async () => {
    const { l1, state } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await bundleRow())
    state.code.set(ACCOUNT.toLowerCase(), "0x60")

    await driver.driveOnce() // submits
    const send = (await store.get(id))!.sendRecords[0]
    state.receipts.set(send.txHash, { success: true })
    state.userOpOk.set(send.txHash, false) // UserOperationEvent.success == false

    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("failed")
  })

  it("closes failed when handleOps itself reverted (validation failure)", async () => {
    const { l1, state } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await bundleRow())
    state.code.set(ACCOUNT.toLowerCase(), "0x60")

    await driver.driveOnce()
    const send = (await store.get(id))!.sendRecords[0]
    state.receipts.set(send.txHash, { success: false })

    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("failed")
  })

  it("expires a bundle whose deploy never lands, without ever sending an L1 tx", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await bundleRow({ driveUntil: clock + 100 }))

    await driver.driveOnce() // waiting_deploy
    clock += 200
    await driver.driveOnce()

    const row = await store.get(id)
    expect(row?.status).toBe("expired")
    expect(row?.sendRecords).toHaveLength(0)
    expect(broadcasts).toHaveLength(0) // no nonce was ever consumed, so there is nothing to cancel
  })
})

describe("RegistrationDriver — lease-loss stop contract", () => {
  it("does not submit anything once the lease is lost", async () => {
    const { l1, broadcasts } = fakeL1()
    const lease = { lost: true, acquire: async () => {}, release: async () => {} }
    const { driver } = makeDriver(l1, lease)
    const id = idOf(await deployRow())

    await driver.driveOnce()

    expect(broadcasts).toHaveLength(0)
    expect((await store.get(id))?.status).toBe("accepted") // untouched
  })

  it("stops mid-pass when the lease drops between rows", async () => {
    const { l1, broadcasts } = fakeL1()
    const lease = { lost: false, acquire: async () => {}, release: async () => {} }
    const { driver } = makeDriver(l1, lease)
    await deployRow()
    // Losing the lease before the pass starts halts it before any submit.
    lease.lost = true
    await driver.driveOnce()
    expect(broadcasts).toHaveLength(0)
  })
})

describe("RegistrationDriver — boot reconciliation", () => {
  it("rebroadcasts a journaled send that is still at/above the floor (idempotent, same hash)", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow())
    await driver.driveOnce()
    const before = (await store.get(id))!.sendRecords[0]
    broadcasts.length = 0

    await driver.reconcile()

    // Same raw tx re-sent; no new send record (no replacement needed).
    expect(broadcasts).toEqual([before.rawTx])
    expect((await store.get(id))?.sendRecords).toHaveLength(1)
  })

  it("same-nonce replaces a journaled send that fell below the floor, bumped on both fields", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow())
    await driver.driveOnce()
    const before = (await store.get(id))!.sendRecords[0]
    broadcasts.length = 0

    // The floor rose while the process was down — a blind rebroadcast would head-of-line-block.
    state.floor = { maxFeePerGas: 9_000_000_000n, maxPriorityFeePerGas: 5_000_000_000n }
    await driver.reconcile()

    const row = await store.get(id)
    expect(row?.sendRecords).toHaveLength(2)
    const replacement = row!.sendRecords[1]
    expect(replacement.reason).toBe("replacement")
    expect(row?.l1Nonce).toBe(0n) // same nonce
    expect(BigInt(replacement.maxFeePerGas)).toBeGreaterThanOrEqual(9_000_000_000n)
    expect(BigInt(replacement.maxPriorityFeePerGas)).toBeGreaterThanOrEqual(5_000_000_000n)
    expect(BigInt(replacement.maxFeePerGas)).toBeGreaterThan(BigInt(before.maxFeePerGas))
    expect(broadcasts).toEqual([replacement.rawTx])
  })

  it("closes a send that mined during the downtime instead of replacing its spent nonce", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow())
    await driver.driveOnce()
    const sent = (await store.get(id))!.sendRecords[0]
    broadcasts.length = 0

    // It mined just before the crash, and the floor rose while the process was down — so the
    // fee comparison alone would price a replacement on a nonce that is already spent.
    state.receipts.set(sent.txHash, { success: true })
    state.code.set(ACCOUNT.toLowerCase(), "0xbeef")
    state.floor = { maxFeePerGas: 9_000_000_000n, maxPriorityFeePerGas: 5_000_000_000n }

    await driver.reconcile()

    const row = await store.get(id)
    expect(row?.status).toBe("mined")
    expect(row?.sendRecords).toHaveLength(1) // no replacement signed
    expect(broadcasts).toEqual([])
  })

  it("keeps sweeping after a row throws, so one unreconcilable row cannot disable the submitter", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const first = idOf(await deployRow())
    const { driver } = makeDriver(l1)
    await driver.driveOnce()
    const firstSend = (await store.get(first))!.sendRecords[0]
    broadcasts.length = 0

    // The first row's receipt read fails outright (an RPC that answers for nothing else).
    const failing: DriverL1 = {
      ...l1,
      receipt: async (h) => {
        if (h === firstSend.txHash) throw new Error("rpc down for this hash")
        return state.receipts.get(h) ?? null
      },
    }
    const second = idOf(
      await store.insertDeploy({
        account: ("0x" + "b2".repeat(20)) as Address,
        bootstrap: BOOTSTRAP,
        driveUntil: clock + 3600,
      }),
    )
    const { driver: d2 } = makeDriver(failing)
    await d2.driveOnce()
    const secondSend = (await store.get(second))!.sendRecords[0]
    broadcasts.length = 0

    // Reconcile must not throw — the caller reads a throw as "this task cannot drive at all".
    await expect(d2.reconcile()).resolves.toBeUndefined()
    // The healthy row was still reconciled.
    expect(broadcasts).toContain(secondSend.rawTx)
  })
})

describe("RegistrationDriver — steady-state re-pricing (RBF)", () => {
  it("re-prices a stranded work send at bumped fees when it stalls before drive_until", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow()) // drive_until = clock + 3600 (far away)
    await driver.driveOnce() // submit at floor
    const first = (await store.get(id))!.sendRecords[0]
    broadcasts.length = 0

    // Well before drive_until, but the send has sat unmined past the replace window.
    clock += REPLACE_AFTER_SEC + 5
    await driver.driveOnce()

    const row = await store.get(id)
    expect(row?.status).toBe("submitted") // re-priced, NOT cancelled
    expect(row?.sendRecords).toHaveLength(2)
    const replacement = row!.sendRecords[1]
    expect(replacement.reason).toBe("replacement")
    expect(row?.l1Nonce).toBe(0n) // same nonce
    expect(BigInt(replacement.maxFeePerGas)).toBeGreaterThan(BigInt(first.maxFeePerGas))
    expect(BigInt(replacement.maxPriorityFeePerGas)).toBeGreaterThan(BigInt(first.maxPriorityFeePerGas))
    expect(broadcasts).toEqual([replacement.rawTx])
  })

  it("leaves a work send alone while it is still within the replace window (throttle)", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow())
    await driver.driveOnce()
    broadcasts.length = 0

    clock += REPLACE_AFTER_SEC - 5 // under the window
    await driver.driveOnce()

    expect((await store.get(id))?.sendRecords).toHaveLength(1) // no replacement
    expect(broadcasts).toHaveLength(0)
  })

  it("rebumps a pending cancel that has not mined — a stuck cancel must not wedge the nonce", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    const id = idOf(await deployRow({ driveUntil: clock + 100 }))
    await driver.driveOnce() // submit work
    clock += 200
    await driver.driveOnce() // past drive_until -> cancel (cancelling)
    const cancel1 = (await store.get(id))!.sendRecords.at(-1)!
    expect(cancel1.reason).toBe("cancel")
    broadcasts.length = 0

    // The cancel sits unmined past the replace window -> rebumped at the same nonce.
    clock += REPLACE_AFTER_SEC + 5
    await driver.driveOnce()

    const row = await store.get(id)
    expect(row?.status).toBe("cancelling")
    expect(row?.sendRecords).toHaveLength(3) // work, cancel1, cancel2
    const cancel2 = row!.sendRecords.at(-1)!
    expect(cancel2.reason).toBe("cancel")
    expect(BigInt(cancel2.maxFeePerGas)).toBeGreaterThan(BigInt(cancel1.maxFeePerGas))
    expect(broadcasts).toEqual([cancel2.rawTx])
  })

  it("stops at the fee cap — a capped send is not re-priced (the bump can't clear the node's bar)", async () => {
    const { l1, state, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1)
    // The floor already sits at the caps, so the first send is capped out from the start.
    state.floor = { ...FEE_CAPS }
    const id = idOf(await deployRow())
    await driver.driveOnce()
    expect(BigInt((await store.get(id))!.sendRecords[0].maxFeePerGas)).toBe(FEE_CAPS.maxFeePerGas)
    broadcasts.length = 0

    clock += REPLACE_AFTER_SEC + 5
    await driver.driveOnce()

    expect((await store.get(id))?.sendRecords).toHaveLength(1) // no runaway replacement
    expect(broadcasts).toHaveLength(0)
  })
})

describe("RegistrationDriver — nonce discipline", () => {
  it("assigns distinct increasing nonces to concurrent rows in one pass", async () => {
    const { l1, state } = fakeL1()
    const { driver } = makeDriver(l1)
    state.pendingNonce = 7
    const a = idOf(await deployRow())
    const b = idOf(
      await store.insertDeploy({
        account: ("0x" + "b2".repeat(20)) as Address,
        bootstrap: BOOTSTRAP,
        driveUntil: clock + 3600,
      }),
    )

    await driver.driveOnce()

    expect((await store.get(a))?.l1Nonce).toBe(7n)
    expect((await store.get(b))?.l1Nonce).toBe(8n)
  })
})

describe("RegistrationDriver — gas ceiling hold", () => {
  const gate = (under: boolean) => ({ isUnderCeiling: async () => under })

  it("holds a new send while over the ceiling, then submits once it clears", async () => {
    const { l1, broadcasts } = fakeL1()
    let under = false
    const { driver } = makeDriver(l1, undefined, { isUnderCeiling: async () => under })
    const id = idOf(await deployRow())

    await driver.driveOnce()
    // Held, not failed: the row stays open and unspent so it resumes when the spike passes.
    expect((await store.get(id))?.status).toBe("accepted")
    expect((await store.get(id))?.sendRecords).toHaveLength(0)
    expect(broadcasts).toHaveLength(0)

    under = true
    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("submitted")
    expect(broadcasts).toHaveLength(1)
  })

  it("does not bump a stalled work send while over the ceiling", async () => {
    const { l1, broadcasts } = fakeL1()
    let under = true
    const { driver } = makeDriver(l1, undefined, { isUnderCeiling: async () => under })
    const id = idOf(await deployRow())
    await driver.driveOnce()
    expect((await store.get(id))?.sendRecords).toHaveLength(1)
    broadcasts.length = 0

    // Stalled past the replace window, but bumping bids MORE for the same op.
    under = false
    clock += REPLACE_AFTER_SEC + 1
    await driver.driveOnce()
    expect((await store.get(id))?.sendRecords).toHaveLength(1)
    expect(broadcasts).toHaveLength(0)
  })

  it("still cancels a stuck nonce while over the ceiling — a held cancel wedges the whole stream", async () => {
    const { l1, broadcasts } = fakeL1()
    const { driver } = makeDriver(l1, undefined, gate(false))
    const id = idOf(
      await store.insertNonceCancel({ account: ACCOUNT, l1Nonce: 3n, driveUntil: clock + 3600 }),
    )

    await driver.driveOnce()

    const row = await store.get(id)
    expect(row?.status).toBe("cancelling")
    expect(row?.sendRecords).toHaveLength(1)
    expect(broadcasts).toHaveLength(1)
  })
})

describe("RegistrationDriver — a tick never rejects", () => {
  // driveOnce runs on an interval. A rejection escaping it is an unhandled rejection, which ends
  // the process — so a transient RPC failure must degrade to a skipped tick, not an outage.
  it("survives a failing nonce read and drives normally on the next tick", async () => {
    const { l1, broadcasts } = fakeL1()
    let rpcUp = false
    const flaky: DriverL1 = {
      ...l1,
      pendingNonce: async () => {
        if (!rpcUp) throw new Error("The request took too long to respond.")
        return 0
      },
    }
    const { driver } = makeDriver(flaky)
    const id = idOf(await deployRow())

    await expect(driver.driveOnce()).resolves.toBeUndefined()
    expect((await store.get(id))?.status).toBe("accepted") // nothing submitted, nothing lost

    rpcUp = true
    await driver.driveOnce()
    expect((await store.get(id))?.status).toBe("submitted")
    expect(broadcasts).toHaveLength(1)
  })

  it("survives a failing journal read", async () => {
    const { l1 } = fakeL1()
    const { driver } = makeDriver(l1)
    const broken = { ...store, loadOpen: async () => { throw new Error("pg connection lost") } }
    const d = new RegistrationDriver(
      broken as unknown as PgInflightStore,
      { lost: false, acquire: async () => {}, release: async () => {} },
      l1,
      { bumpPct: 25, feeCaps: FEE_CAPS, replaceAfterSec: REPLACE_AFTER_SEC },
      () => clock,
    )
    await expect(d.driveOnce()).resolves.toBeUndefined()
    // The re-entry guard released, so the next tick can still run.
    await expect(d.driveOnce()).resolves.toBeUndefined()
  })
})
