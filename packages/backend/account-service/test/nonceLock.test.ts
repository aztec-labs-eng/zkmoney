/**
 * NonceLock serializes the bundler EOA's transactions so each fetches a fresh
 * pending nonce and submits one at a time — the "single bundler-EOA nonce manager"
 * of Q8. The two invariants that protect the EOA's nonce sequence: strict
 * one-at-a-time ordering, and survival of a rejecting task (a reverted relay must
 * not wedge the chain for the next op).
 */

import { describe, expect, it } from "vitest"

import { NonceLock } from "../src/services/bundler/bundler_service.js"

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("NonceLock", () => {
  it("runs tasks strictly one at a time, in submission order", async () => {
    const lock = new NonceLock()
    const events: string[] = []
    const task = (id: string) => async () => {
      events.push(`start:${id}`)
      await tick()
      events.push(`end:${id}`)
      return id
    }

    const results = await Promise.all([lock.run(task("a")), lock.run(task("b")), lock.run(task("c"))])

    expect(results).toEqual(["a", "b", "c"])
    // No task starts before the previous one ends — never interleaved.
    expect(events).toEqual(["start:a", "end:a", "start:b", "end:b", "start:c", "end:c"])
  })

  it("keeps the chain alive after a task rejects", async () => {
    const lock = new NonceLock()
    const failed = lock.run(async () => {
      throw new Error("relay reverted")
    })
    await expect(failed).rejects.toThrow("relay reverted")

    // The next task still runs rather than inheriting the rejection.
    await expect(lock.run(async () => "next")).resolves.toBe("next")
  })
})
