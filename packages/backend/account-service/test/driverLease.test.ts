import { describe, expect, it } from "vitest"
import pg from "pg"

import { createDriverLease } from "../src/db/advisoryLock.js"

// Isolated test key (the test DB is throwaway, but keep it distinct from the real driver key).
const KEY = 0x7e57

async function connectedClient(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL })
  await c.connect()
  return c
}

describe("createDriverLease", () => {
  it("grants to exactly one holder; a second acquire blocks until the holder releases", async () => {
    const c1 = await connectedClient()
    const c2 = await connectedClient()
    try {
      const l1 = createDriverLease(c1, KEY)
      const l2 = createDriverLease(c2, KEY)
      await l1.acquire()

      // l2.acquire() must NOT resolve while l1 holds it.
      let acquired2 = false
      const pending = l2.acquire().then(() => {
        acquired2 = true
      })
      await new Promise((r) => setTimeout(r, 150))
      expect(acquired2).toBe(false)

      // Releasing l1 unblocks l2.
      await l1.release()
      await pending
      expect(acquired2).toBe(true)
      await l2.release()
    } finally {
      await c1.end()
      await c2.end()
    }
  })

  it("latches `lost` when the lease connection ends", async () => {
    const c1 = await connectedClient()
    const lease = createDriverLease(c1, KEY)
    await lease.acquire()
    expect(lease.lost).toBe(false)
    await c1.end()
    expect(lease.lost).toBe(true)
  })

  it("a dropped holder auto-releases the lock so the next task can acquire", async () => {
    const c1 = await connectedClient()
    const c2 = await connectedClient()
    try {
      const l1 = createDriverLease(c1, KEY)
      await l1.acquire()
      // Drop the holder's connection — Postgres auto-releases the session-scoped lock.
      await c1.end()

      const l2 = createDriverLease(c2, KEY)
      await l2.acquire() // would block forever if the drop hadn't released it
      await l2.release()
    } finally {
      await c2.end()
    }
  })
})
