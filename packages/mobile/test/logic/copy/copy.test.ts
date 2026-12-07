import assert from "node:assert/strict"
import { test } from "node:test"
import { COPIED_MS, createCopy, type CopyClock } from "../../../src/logic/copy/copy.ts"

/** A beat whose clipboard lands each copy unless the test refuses it, on a clock the test moves. */
function world() {
  let now = 10_000
  const waits: { until: number; done(): void }[] = []
  const clock: CopyClock = {
    now: () => now,
    wait: (ms) => new Promise((done) => waits.push({ until: now + ms, done })),
  }
  const written: string[] = []
  let refuse = false
  const beat = createCopy({
    clock,
    write: async (text) => {
      if (refuse) return false
      written.push(text)
      return true
    },
  })
  return {
    beat,
    written,
    refuse: () => void (refuse = true),
    /** Moves the clock on, ending each wait it passes. */
    async pass(ms: number) {
      now += ms
      for (const wait of waits.filter((w) => w.until <= now)) {
        waits.splice(waits.indexOf(wait), 1)
        wait.done()
      }
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

test("a landed copy writes its text and shows its key until the beat ends", async () => {
  const w = world()
  assert.equal(await w.beat.copy("address", "0xabc"), true)
  assert.deepEqual(w.written, ["0xabc"])
  assert.equal(w.beat.get().copied?.key, "address")
  await w.pass(COPIED_MS - 1)
  assert.equal(w.beat.get().copied?.key, "address")
  await w.pass(1)
  assert.equal(w.beat.get().copied, undefined)
})

test("a later copy moves the beat to its key, and the earlier copy's end doesn't end it", async () => {
  const w = world()
  await w.beat.copy("address", "0xabc")
  await w.pass(1_500)
  await w.beat.copy("link", "https://zk.money/p/1")
  assert.equal(w.beat.get().copied?.key, "link")
  await w.pass(500)
  assert.equal(w.beat.get().copied?.key, "link")
  await w.pass(1_500)
  assert.equal(w.beat.get().copied, undefined)
})

test("a copy the phone refused shows nothing and says so", async () => {
  const w = world()
  w.refuse()
  assert.equal(await w.beat.copy("address", "0xabc"), false)
  assert.equal(w.beat.get().copied, undefined)
})

test("the state stays the same object until it changes, and each change tells the screen", async () => {
  const w = world()
  let changes = 0
  w.beat.subscribe(() => changes++)
  const empty = w.beat.get()
  await w.pass(COPIED_MS)
  assert.equal(w.beat.get(), empty)
  await w.beat.copy("tag", "kai.zk.money")
  await w.pass(COPIED_MS)
  assert.equal(changes, 2)
})
