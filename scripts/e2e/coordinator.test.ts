import assert from "node:assert/strict"
import { test } from "node:test"
import { ChainCoordinator, Once, SerialQueue, SuiteQueue } from "./coordinator.js"
import { suiteHandle } from "./client.js"

test("overlapping requests observe the same progress instead of adding blocks", async () => {
  let height = 10
  let mines = 0
  const chain = new ChainCoordinator(
    {
      block: async () => height,
      mine: async () => {
        mines++
        height++
      },
      warp: async () => {},
    },
    0,
  )
  chain.activate("a", "ordinary")
  chain.activate("b", "ordinary")
  const results = await Promise.all([chain.progress("a", 10, 2), chain.progress("b", 10, 2)])
  assert.equal(mines, 2)
  assert.deepEqual(results, [{ block: 12 }, { block: 12 }])
})

test("a real transaction's progress satisfies a pending mining request", async () => {
  let mines = 0
  const chain = new ChainCoordinator(
    {
      block: async () => 15,
      mine: async () => {
        mines++
      },
      warp: async () => {},
    },
    0,
  )
  chain.activate("a", "ordinary")
  assert.deepEqual(await chain.progress("a", 10, 2), { block: 15 })
  assert.equal(mines, 0)
})

test("expiry exclusivity covers the entire active scenario and ordinary suites cannot warp", async () => {
  let seconds = 0
  const chain = new ChainCoordinator(
    {
      block: async () => 10,
      mine: async () => {},
      warp: async (by) => {
        seconds += by
      },
    },
    0,
  )
  chain.activate("ordinary", "ordinary")
  assert.throws(() => chain.activate("expiry", "expiry"), /exclusive/)
  await assert.rejects(chain.warp("ordinary", 605), /exclusive/)
  chain.deactivate("ordinary")
  chain.activate("expiry", "expiry")
  assert.throws(() => chain.activate("next", "ordinary"), /exclusive/)
  assert.throws(() => chain.activate("second-expiry", "expiry"), /exclusive/)
  await chain.warp("expiry", 605)
  assert.equal(seconds, 605)
  await assert.rejects(chain.warp("expiry", -1), /Invalid/)
  chain.deactivate("expiry")
  chain.deactivate("expiry")
  assert.throws(() => chain.progress("expiry", 10, 1), /Inactive/)
})

test("duplicate funding requests return one confirmed result and reject conflicting IDs", async () => {
  const once = new Once()
  let sends = 0
  const send = async () => {
    sends++
    await new Promise((r) => setTimeout(r, 10))
    return { hash: "0x123", confirmed: true }
  }
  const results = await Promise.all([
    once.run("suite:id", { amount: 5 }, send),
    once.run("suite:id", { amount: 5 }, send),
  ])
  assert.equal(sends, 1)
  assert.deepEqual(results[0], results[1])
  assert.throws(() => once.run("suite:id", { amount: 6 }, send), /different input/)
})

test("an uncertain failed funding request is never resubmitted", async () => {
  const once = new Once()
  let sends = 0
  const send = async () => {
    sends++
    throw new Error("receipt unavailable")
  }
  await assert.rejects(once.run("id", {}, send), /receipt unavailable/)
  await assert.rejects(once.run("id", {}, send), /receipt unavailable/)
  assert.equal(sends, 1)
})

test("failed operations release the owner nonce queue", async () => {
  const queue = new SerialQueue()
  const calls: string[] = []
  const first = queue.run(async () => {
    calls.push("first")
    throw new Error("revert")
  })
  const second = queue.run(async () => {
    calls.push("second")
    return "confirmed"
  })
  await assert.rejects(first, /revert/)
  assert.equal(await second, "confirmed")
  assert.deepEqual(calls, ["first", "second"])
})

test("fixture handles separate run attempts, suites and cases", () => {
  const old = { run: process.env.E2E_RUN_KEY, suite: process.env.E2E_SUITE_ID }
  try {
    process.env.E2E_RUN_KEY = "123-1"
    process.env.E2E_SUITE_ID = "a"
    const first = suiteHandle("creator")
    assert.equal(first, suiteHandle("creator"))
    assert.notEqual(first, suiteHandle("recipient"))
    process.env.E2E_SUITE_ID = "b"
    assert.notEqual(first, suiteHandle("creator"))
    process.env.E2E_SUITE_ID = "a"
    process.env.E2E_RUN_KEY = "123-2"
    assert.notEqual(first, suiteHandle("creator"))
  } finally {
    if (old.run === undefined) delete process.env.E2E_RUN_KEY
    else process.env.E2E_RUN_KEY = old.run
    if (old.suite === undefined) delete process.env.E2E_SUITE_ID
    else process.env.E2E_SUITE_ID = old.suite
  }
})

test("lanes claim each ordinary suite once and a retried request does not consume a second", () => {
  const queue = new SuiteQueue(["a", "b"])
  assert.equal(queue.claim("lane-1:r1"), "a")
  assert.equal(queue.claim("lane-1:r1"), "a")
  assert.equal(queue.claim("lane-2:r1"), "b")
  assert.equal(queue.claim("lane-1:r2"), null)
  assert.equal(queue.claim("lane-1:r2"), null)
  assert.equal(queue.claim("lane-3:r1"), null)
})
