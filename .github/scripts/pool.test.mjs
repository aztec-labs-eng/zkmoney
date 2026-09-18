import { test } from "node:test"
import assert from "node:assert/strict"
import { pool } from "./pool.mjs"

test("results keep the order of the items", async () => {
  const doubled = await pool([1, 2, 3, 4, 5], async (item) => item * 2, 2)
  assert.deepEqual(doubled, [2, 4, 6, 8, 10])
})

test("a failure stops the pool from starting further work", async () => {
  const started = []
  await assert.rejects(
    pool(
      [1, 2, 3, 4, 5, 6, 7, 8],
      async (item) => {
        started.push(item)
        await new Promise((resolve) => setTimeout(resolve, 1))
        if (item === 1) throw new Error("first item failed")
      },
      2,
    ),
    /first item failed/,
  )
  assert.ok(!started.includes(8), `item 8 ran after the failure: ${started}`)
})

test("a failure waits for the work that already started", async () => {
  let running = 0
  await assert.rejects(
    pool(
      [1, 2],
      async (item) => {
        running++
        await new Promise((resolve) => setTimeout(resolve, item === 1 ? 1 : 20))
        running--
        if (item === 1) throw new Error("fast item failed")
      },
      2,
    ),
    /fast item failed/,
  )
  assert.equal(running, 0, "the pool returned while work was still in flight")
})

test("the first failure is the one reported", async () => {
  await assert.rejects(
    pool(
      [1, 2],
      async (item) => {
        await new Promise((resolve) => setTimeout(resolve, item * 5))
        throw new Error(`item ${item} failed`)
      },
      2,
    ),
    /item 1 failed/,
  )
})
