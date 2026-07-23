import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { PgInflightStore, type SendRecord } from "../src/stores/PgInflightStore.js"

const pool = createPool()
const store = new PgInflightStore(pool)

const ACCOUNT = ("0x" + "a1".repeat(20)) as Address
const ACCOUNT_B = ("0x" + "b2".repeat(20)) as Address
const BOOTSTRAP = ("0x" + "cd".repeat(20)) as Address
const NAME = ("0x" + "11".repeat(32)) as Hex
const OP_HASH = ("0x" + "22".repeat(32)) as Hex
const OP_HASH_2 = ("0x" + "33".repeat(32)) as Hex
const RAW = ("0x" + "ee".repeat(50)) as Hex

const DRIVE_UNTIL = Math.floor(Date.now() / 1000) + 3600

function send(over: Partial<SendRecord> = {}): SendRecord {
  return {
    txHash: ("0x" + "77".repeat(32)) as Hex,
    rawTx: RAW,
    maxFeePerGas: "2000000000",
    maxPriorityFeePerGas: "1000000000",
    reason: "original",
    sentAt: Math.floor(Date.now() / 1000),
    ...over,
  }
}

beforeEach(async () => {
  await pool.query("TRUNCATE inflight_ops RESTART IDENTITY")
})

afterAll(async () => {
  await pool.end()
})

describe("PgInflightStore lifecycle", () => {
  it("drives a bundle row through its full lifecycle; loadOpen/pollOpen return only open rows", async () => {
    const ins = await store.insertSignupBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: { sender: ACCOUNT },
      nameHash: NAME,
      driveUntil: DRIVE_UNTIL,
    })
    expect(ins.kind).toBe("inserted")
    const id = (ins as { id: number }).id

    // accepted -> submitted with the first send record + pinned L1 nonce.
    expect(
      await store.appendSend(id, {
        expectedStatus: "accepted",
        send: send(),
        newStatus: "submitted",
        l1Nonce: 5n,
      }),
    ).toBe(true)

    let open = await store.loadOpen()
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ status: "submitted", l1Nonce: 5n, opNonce: 0n, nameHash: NAME })
    expect(await store.pollOpen(0)).toHaveLength(1)

    // Close -> mined. loadOpen/pollOpen now exclude it.
    expect(await store.close(id, "mined")).toBe(true)
    expect(await store.loadOpen()).toHaveLength(0)
    expect(await store.pollOpen(0)).toHaveLength(0)
    expect((await store.get(id))?.status).toBe("mined")
  })

  it("pollOpen(sinceId) only returns rows newer than the cursor", async () => {
    const a = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const b = await store.insertDeploy({ account: ACCOUNT_B, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const idA = (a as { id: number }).id
    const fresh = await store.pollOpen(idA)
    expect(fresh.map((r) => r.id)).toEqual([(b as { id: number }).id])
  })
})

describe("PgInflightStore idempotency + fanout guards", () => {
  it("a duplicate userOpHash conflicts (idempotency anchor)", async () => {
    const first = await store.insertSignupBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: {},
      nameHash: NAME,
      driveUntil: DRIVE_UNTIL,
    })
    expect(first.kind).toBe("inserted")
    // Same userOpHash, even a different account/nonce, cannot open a second row.
    const dup = await store.insertUpdateBundle({
      account: ACCOUNT_B,
      userOpHash: OP_HASH,
      opNonce: 9n,
      packedOp: {},
      driveUntil: DRIVE_UNTIL,
    })
    expect(dup.kind).toBe("conflict")
  })

  it("a second OPEN bundle for the same (account, opNonce) with a different hash conflicts", async () => {
    await store.insertSignupBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 7n,
      packedOp: {},
      nameHash: NAME,
      driveUntil: DRIVE_UNTIL,
    })
    const fanout = await store.insertUpdateBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH_2,
      opNonce: 7n,
      packedOp: {},
      driveUntil: DRIVE_UNTIL,
    })
    expect(fanout.kind).toBe("conflict")
    expect((await store.getOpenBundle(ACCOUNT, 7n))?.userOpHash).toBe(OP_HASH)
  })

  it("a new (account, opNonce) bundle is accepted once the prior one is terminal", async () => {
    const first = await store.insertSignupBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 7n,
      packedOp: {},
      nameHash: NAME,
      driveUntil: DRIVE_UNTIL,
    })
    await store.close((first as { id: number }).id, "expired")
    // Same nonce, fresh op after the loser expired — allowed (the partial unique index is open-only).
    const reissue = await store.insertUpdateBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH_2,
      opNonce: 7n,
      packedOp: {},
      driveUntil: DRIVE_UNTIL,
    })
    expect(reissue.kind).toBe("inserted")
  })

  it("a double-tapped open deploy for one account conflicts", async () => {
    const first = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    expect(first.kind).toBe("inserted")
    const second = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    expect(second.kind).toBe("conflict")
  })

  it("getOpenDeploy resolves the row regardless of query-address casing (predicted addresses are checksummed)", async () => {
    // Same 20 bytes as its lowercase form, but mixed case like a checksummed predicted address.
    const MIXED = ("0x" + "Ab".repeat(20)) as Address
    const ins = await store.insertDeploy({ account: MIXED, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const id = (ins as { id: number }).id
    // Stored as raw bytes (read back lowercased), yet a checksummed-casing lookup still finds it.
    expect((await store.getOpenDeploy(MIXED))?.id).toBe(id)
    expect((await store.getOpenDeploy(("0x" + "ab".repeat(20)) as Address))?.id).toBe(id)
    // A different account misses; and once terminal, the row is no longer open.
    expect(await store.getOpenDeploy(ACCOUNT_B)).toBeNull()
    await store.close(id, "mined")
    expect(await store.getOpenDeploy(MIXED)).toBeNull()
  })
})

describe("PgInflightStore nonce_cancel", () => {
  it("drives an orphan nonce_cancel journal -> cancelling -> expired; a duplicate open cancel conflicts", async () => {
    const ins = await store.insertNonceCancel({ l1Nonce: 42n, driveUntil: DRIVE_UNTIL })
    expect(ins.kind).toBe("inserted")
    const id = (ins as { id: number }).id

    // A second open cancel for the same L1 nonce cannot coexist.
    const dup = await store.insertNonceCancel({ l1Nonce: 42n, driveUntil: DRIVE_UNTIL })
    expect(dup.kind).toBe("conflict")

    expect(
      await store.appendSend(id, { expectedStatus: "accepted", send: send({ reason: "cancel" }), newStatus: "cancelling" }),
    ).toBe(true)
    expect(await store.close(id, "expired")).toBe(true)
    // With the row terminal, a fresh cancel for that nonce is allowed again.
    expect((await store.insertNonceCancel({ l1Nonce: 42n, driveUntil: DRIVE_UNTIL })).kind).toBe("inserted")
  })
})

describe("PgInflightStore per-kind constraints", () => {
  it("a signup bundle without a nameHash is rejected", async () => {
    await expect(
      store.insertSignupBundle({
        account: ACCOUNT,
        userOpHash: OP_HASH,
        opNonce: 0n,
        packedOp: {},
        nameHash: undefined as unknown as Hex,
        driveUntil: DRIVE_UNTIL,
      }),
    ).rejects.toThrow(/nameHash/)
  })

  it("an UPDATE bundle with a NULL nameHash is accepted", async () => {
    const ins = await store.insertUpdateBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: {},
      driveUntil: DRIVE_UNTIL,
    })
    expect(ins.kind).toBe("inserted")
    expect((await store.get((ins as { id: number }).id))?.nameHash).toBeNull()
  })

  it("the DB CHECK rejects a deploy row without a bootstrap and a bundle without an op_nonce", async () => {
    await expect(
      pool.query(`INSERT INTO inflight_ops (kind, account, drive_until, status) VALUES ('deploy', $1, $2, 'accepted')`, [
        Buffer.from(ACCOUNT.slice(2), "hex"),
        String(DRIVE_UNTIL),
      ]),
    ).rejects.toThrow(/inflight_deploy_chk/)

    await expect(
      pool.query(
        `INSERT INTO inflight_ops (kind, account, user_op_hash, drive_until, status)
           VALUES ('bundle', $1, $2, $3, 'accepted')`,
        [Buffer.from(ACCOUNT.slice(2), "hex"), Buffer.from(OP_HASH.slice(2), "hex"), String(DRIVE_UNTIL)],
      ),
    ).rejects.toThrow(/inflight_bundle_chk/)
  })
})

describe("PgInflightStore send records + terminal redaction", () => {
  it("accumulates multiple send records; a receipt matches against any recorded hash", async () => {
    const ins = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const id = (ins as { id: number }).id
    const H1 = ("0x" + "a1".repeat(32)) as Hex
    const H2 = ("0x" + "a2".repeat(32)) as Hex
    const H3 = ("0x" + "a3".repeat(32)) as Hex

    await store.appendSend(id, { expectedStatus: "accepted", send: send({ txHash: H1, reason: "original" }), newStatus: "submitted", l1Nonce: 3n })
    await store.appendSend(id, { expectedStatus: "submitted", send: send({ txHash: H2, reason: "replacement" }) })
    await store.appendSend(id, { expectedStatus: "submitted", send: send({ txHash: H3, reason: "cancel" }), newStatus: "cancelling" })

    const row = await store.get(id)
    expect(row?.sendRecords.map((s) => s.txHash)).toEqual([H1, H2, H3])
    // Any recorded hash resolves the nonce.
    expect(row?.sendRecords.some((s) => s.txHash === H2)).toBe(true)
  })

  it("terminal close nulls packed_op and every send record rawTx, retaining hashes + status key", async () => {
    const ins = await store.insertSignupBundle({
      account: ACCOUNT,
      userOpHash: OP_HASH,
      opNonce: 0n,
      packedOp: { sender: ACCOUNT, signature: "0xdeadbeef" },
      nameHash: NAME,
      driveUntil: DRIVE_UNTIL,
    })
    const id = (ins as { id: number }).id
    await store.appendSend(id, { expectedStatus: "accepted", send: send({ txHash: ("0x" + "77".repeat(32)) as Hex }), newStatus: "submitted" })

    expect(await store.close(id, "failed")).toBe(true)

    // Still findable by (account, nameHash) — the status-lookup key survives redaction.
    const found = await store.findByAccountName(ACCOUNT, NAME)
    expect(found?.id).toBe(id)
    expect(found?.status).toBe("failed")
    expect(found?.packedOp).toBeNull()
    expect(found?.userOpHash).toBe(OP_HASH)
    // Send-record hash retained (receipt matching), rawTx redacted (bearer).
    expect(found?.sendRecords[0].txHash).toBe(("0x" + "77".repeat(32)))
    expect(found?.sendRecords[0].rawTx).toBeNull()
    expect(found?.sendRecords[0].maxFeePerGas).toBe("2000000000")
  })
})

describe("PgInflightStore guarded transitions", () => {
  it("an expected-status-guarded transition on a stale row writes 0 rows (superseded)", async () => {
    const ins = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const id = (ins as { id: number }).id
    // Move accepted -> waiting_deploy.
    expect(await store.transition(id, { from: "accepted", to: "waiting_deploy" })).toBe(true)
    // A stale caller still thinks it is 'accepted' -> guarded out.
    expect(await store.transition(id, { from: "accepted", to: "submitted" })).toBe(false)
    expect((await store.get(id))?.status).toBe("waiting_deploy")
  })

  it("appendSend is guarded on expected status too", async () => {
    const ins = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const id = (ins as { id: number }).id
    await store.transition(id, { from: "accepted", to: "submitted" })
    // Expecting 'accepted' but the row is 'submitted' -> no write.
    expect(await store.appendSend(id, { expectedStatus: "accepted", send: send() })).toBe(false)
    expect((await store.get(id))?.sendRecords).toHaveLength(0)
  })

  it("transition can tighten a deploy drive_until to a dependent bundle deadline", async () => {
    const ins = await store.insertDeploy({ account: ACCOUNT, bootstrap: BOOTSTRAP, driveUntil: DRIVE_UNTIL })
    const id = (ins as { id: number }).id
    const tighter = DRIVE_UNTIL - 1200
    expect(await store.transition(id, { from: "accepted", to: "waiting_deploy", patch: { driveUntil: tighter } })).toBe(true)
    expect((await store.get(id))?.driveUntil).toBe(tighter)
  })
})
