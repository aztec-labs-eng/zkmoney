import { EventEmitter } from "node:events"
import { afterAll, describe, expect, it, vi } from "vitest"
import type { Pool } from "pg"
import type { Address, Hex } from "viem"

import { createPool } from "../../src/db/pool.js"
import { PgClaimStore } from "../../src/stores/PgClaimStore.js"
import { IdentityHasher } from "../../src/stores/identityHash.js"

const hasher = new IdentityHasher("test-pepper")
const ACCOUNT = ("0x" + "aa".repeat(20)) as Address
const NAME_HASH = ("0x" + "11".repeat(32)) as Hex
const KEY_ID = "test:rollback-suite"

interface Script {
  bodyError?: unknown
  rollbackRejects?: boolean
  connErrorOn?: "afterCommit" | "firstDataQuery"
}

class ScriptedClient extends EventEmitter {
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

function runReserve(pool: Pool) {
  return new PgClaimStore(pool, hasher).reserve({
    keyId: KEY_ID,
    nameHash: NAME_HASH,
    userAddress: ACCOUNT,
    freshNonce: 1n,
    nowSeconds: 1_700_000_000,
    validityWindowSeconds: 600,
    leaseSeconds: 60,
    maxAttempts: 3,
  })
}

describe("teardown via PgClaimStore.attemptReserve", () => {
  it("clean rollback: original error reaches the caller and the client is recycled", async () => {
    const { pool, clients } = scriptedPool({ bodyError: new Error("boom") })
    await expect(runReserve(pool)).rejects.toThrow("boom")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(undefined)
  })

  it("failed rollback: original error still reaches the caller and the client is destroyed", async () => {
    const { pool, clients } = scriptedPool({ bodyError: new Error("boom"), rollbackRejects: true })
    await expect(runReserve(pool)).rejects.toThrow("boom")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("falsy thrown value with failed rollback: value preserved, client destroyed", async () => {
    const { pool, clients } = scriptedPool({ bodyError: "", rollbackRejects: true })
    await expect(runReserve(pool)).rejects.toBe("")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("connection error mid-transaction: the reset rejects the query, is not uncaught, and destroys", async () => {
    const { pool, clients } = scriptedPool({ connErrorOn: "firstDataQuery" })
    await expect(runReserve(pool)).rejects.toThrow("conn reset")
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("reset landing after a successful COMMIT: result still returned, client destroyed", async () => {
    const { pool, clients } = scriptedPool({ connErrorOn: "afterCommit" })
    await expect(runReserve(pool)).resolves.toMatchObject({ kind: expect.any(String) })
    const [client] = clients
    expect(client.release).toHaveBeenCalledTimes(1)
    expect(client.release).toHaveBeenCalledWith(true)
  })

  it("removes its scoped error listener before release", async () => {
    const { pool, clients } = scriptedPool({ bodyError: new Error("boom") })
    await expect(runReserve(pool)).rejects.toThrow("boom")
    expect(clients[0].listenersAtRelease).toBe(0)
  })
})

describe("teardown against a real pool", () => {
  const pool = createPool()
  const claimStore = new PgClaimStore(pool, hasher)

  afterAll(async () => {
    await pool.query("DELETE FROM domain_claims WHERE key_id = $1", [KEY_ID])
    await pool.end()
  })

  it("a mid-transaction throw rolls back and leaves the pool usable", async () => {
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
})
