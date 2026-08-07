/**
 * Transaction teardown for the two raw-pg stores. Scripted-client cases prove the contract —
 * the original error survives teardown, destroy is driven by teardown state (never the thrown
 * value), exactly one release — parameterized over both stores so a fix applied to one cannot
 * pass on the other's happy path. The real-pool cases put pg-pool's own double-release guard
 * and the advisory lock in the loop.
 */
import { EventEmitter } from "node:events"
import { afterAll, describe, expect, it, vi } from "vitest"
import type { Pool } from "pg"
import type { Address, Hex } from "viem"

import { createPool } from "../src/db/pool.js"
import { rollbackQuietly } from "../src/db/rollbackQuietly.js"
import { PgClaimStore } from "../src/stores/PgClaimStore.js"
import { PgSponsorshipQuotaStore } from "../src/stores/PgSponsorshipQuotaStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"

const hasher = new IdentityHasher("test-pepper")
const ACCOUNT = ("0x" + "aa".repeat(20)) as Address
const NAME_HASH = ("0x" + "11".repeat(32)) as Hex
const KEY_ID = "test:rollback-suite"
const SUBJECT = "app-attest:rollback-suite"

describe("rollbackQuietly", () => {
  it("returns true when ROLLBACK succeeds", async () => {
    const client = { query: vi.fn().mockResolvedValue(undefined) }
    await expect(rollbackQuietly(client as never)).resolves.toBe(true)
    expect(client.query).toHaveBeenCalledWith("ROLLBACK")
  })

  it("returns false without throwing when ROLLBACK rejects", async () => {
    const client = { query: vi.fn().mockRejectedValue(new Error("terminated")) }
    await expect(rollbackQuietly(client as never)).resolves.toBe(false)
  })
})

/**
 * Scripted client, faithful to pg's failure semantics: a connection error during an active query
 * both emits `error` on the client AND rejects that query with the same error (pg marks the
 * connection non-queryable before emitting), and a late reset can land AFTER a successful COMMIT
 * — modeled by emitting as the COMMIT settles, while the scoped listener is still attached.
 */
interface Script {
  bodyError?: unknown
  rollbackRejects?: boolean
  connErrorOn?: "afterCommit" | "firstDataQuery"
}

class ScriptedClient extends EventEmitter {
  /** Error-listener count at release entry — pg-pool installs its own idle listener after this. */
  listenersAtRelease: number | null = null
  release = vi.fn(() => {
    this.listenersAtRelease = this.listenerCount("error")
  })
  private dataQueries = 0

  constructor(private readonly script: Script) {
    super()
  }

  query(sql: string): Promise<unknown> {
    if (sql === "BEGIN") return Promise.resolve({})
    if (sql === "ROLLBACK") {
      if (this.script.rollbackRejects) {
        return Promise.reject(new Error("rollback failed: connection closed"))
      }
      return Promise.resolve({})
    }
    if (sql === "COMMIT") {
      if (this.script.connErrorOn === "afterCommit") {
        return Promise.resolve({}).then((r) => {
          this.emit("error", new Error("conn reset"))
          return r
        })
      }
      return Promise.resolve({})
    }
    this.dataQueries += 1
    if (this.dataQueries === 1 && this.script.connErrorOn === "firstDataQuery") {
      const reset = new Error("conn reset")
      this.emit("error", reset)
      return Promise.reject(reset)
    }
    if ("bodyError" in this.script) return Promise.reject(this.script.bodyError)
    if (sql.includes("COUNT(*)")) return Promise.resolve({ rows: [{ used: 0, retry_after: null }] })
    if (sql.includes("INSERT")) return Promise.resolve({ rows: [{ nonce: "1" }], rowCount: 1 })
    return Promise.resolve({ rows: [], rowCount: 0 })
  }
}

function scriptedPool(script: Script): { pool: Pool; clients: ScriptedClient[] } {
  const clients: ScriptedClient[] = []
  const pool = {
    connect: async () => {
      const client = new ScriptedClient(script)
      clients.push(client)
      return client
    },
  } as unknown as Pool
  return { pool, clients }
}

const stores = [
  {
    name: "PgClaimStore.attemptReserve",
    run: (pool: Pool) =>
      new PgClaimStore(pool, hasher).reserve({
        keyId: KEY_ID,
        nameHash: NAME_HASH,
        userAddress: ACCOUNT,
        freshNonce: 1n,
        nowSeconds: 1_700_000_000,
        validityWindowSeconds: 600,
        leaseSeconds: 60,
        maxAttempts: 3,
      }),
  },
  {
    name: "PgSponsorshipQuotaStore.claimSlot",
    run: (pool: Pool) =>
      new PgSponsorshipQuotaStore(pool, hasher).claimSlot({
        subject: SUBJECT,
        account: ACCOUNT,
        nonce: 0n,
        windowSeconds: 86_400,
        max: 5,
      }),
  },
]

describe.each(stores)("teardown via $name", ({ run }) => {
  it("clean rollback: original error reaches the caller and the client is recycled", async () => {
    const { pool, clients } = scriptedPool({ bodyError: new Error("boom") })
    await expect(run(pool)).rejects.toThrow("boom")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(undefined)
  })

  it("failed rollback: original error still reaches the caller and the client is destroyed", async () => {
    const { pool, clients } = scriptedPool({ bodyError: new Error("boom"), rollbackRejects: true })
    await expect(run(pool)).rejects.toThrow("boom")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("falsy thrown value with failed rollback: value preserved, client destroyed", async () => {
    const { pool, clients } = scriptedPool({ bodyError: "", rollbackRejects: true })
    await expect(run(pool)).rejects.toBe("")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("connection error mid-transaction: the reset rejects the query, is not uncaught, and destroys", async () => {
    const { pool, clients } = scriptedPool({ connErrorOn: "firstDataQuery" })
    // pg rejects the active query with the connection error itself; that is what the caller sees.
    await expect(run(pool)).rejects.toThrow("conn reset")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("reset landing after a successful COMMIT: result still returned, client destroyed", async () => {
    const { pool, clients } = scriptedPool({ connErrorOn: "afterCommit" })
    await expect(run(pool)).resolves.toMatchObject({ kind: expect.any(String) })
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("removes its scoped error listener before release", async () => {
    const { pool, clients } = scriptedPool({ bodyError: new Error("boom") })
    await expect(run(pool)).rejects.toThrow("boom")
    // At release ENTRY: pg-pool installs its own idle listener during release, so asserting zero
    // listeners after a real release would be wrong — the scoped one must be gone by then.
    expect(clients[0].listenersAtRelease).toBe(0)
  })
})

describe("teardown against a real pool", () => {
  const pool = createPool()
  const claimStore = new PgClaimStore(pool, hasher)
  const quotaStore = new PgSponsorshipQuotaStore(pool, hasher)

  afterAll(async () => {
    await pool.query("DELETE FROM domain_claims WHERE key_id = $1", [KEY_ID])
    await pool.query("DELETE FROM sponsorship_quota WHERE subject = $1", [SUBJECT])
    await pool.end()
  })

  it("a mid-transaction throw rolls back and leaves the pool usable", async () => {
    // BigInt(NaN) throws after BEGIN, before any data query — the non-query-throw path.
    await expect(
      claimStore.reserve({
        keyId: KEY_ID,
        nameHash: NAME_HASH,
        userAddress: ACCOUNT,
        freshNonce: 1n,
        nowSeconds: NaN,
        validityWindowSeconds: 600,
        leaseSeconds: 60,
        maxAttempts: 3,
      }),
    ).rejects.toThrow(RangeError)
    const after = await claimStore.reserve({
      keyId: KEY_ID,
      nameHash: NAME_HASH,
      userAddress: ACCOUNT,
      freshNonce: 2n,
      nowSeconds: Math.floor(Date.now() / 1000),
      validityWindowSeconds: 600,
      leaseSeconds: 60,
      maxAttempts: 3,
    })
    expect(after.kind).toBe("reserved")
  })

  it("a failed claimSlot releases the advisory lock for the next claim on the same subject", async () => {
    // NaN windowSeconds fails inside make_interval, after the advisory lock is taken.
    await expect(
      quotaStore.claimSlot({
        subject: SUBJECT,
        account: ACCOUNT,
        nonce: 0n,
        windowSeconds: NaN,
        max: 5,
      }),
    ).rejects.toThrow()
    // Bounded by the suite timeout: hangs here mean the lock leaked.
    const after = await quotaStore.claimSlot({
      subject: SUBJECT,
      account: ACCOUNT,
      nonce: 0n,
      windowSeconds: 86_400,
      max: 5,
    })
    expect(after.kind).toBe("new")
  })
})
