import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ChainCoordinator,
  Once,
  SerialQueue,
  SuiteLifecycle,
  assertSafeChainDrift,
} from "../src/coordinator.js"
import { suiteHandle } from "../src/suite-client.js"
import { expectedSuites, findSuite, manifest } from "../src/manifest.js"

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
  chain.activate("a")
  chain.activate("b")
  const results = await Promise.all([chain.progress("a", 10, 2), chain.progress("b", 10, 2)])
  assert.equal(mines, 2)
  assert.deepEqual(results, [{ block: 12 }, { block: 12 }])
})

test("a target sampled from the tip means count blocks beyond it, shared across lanes", async () => {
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
  chain.activate("a")
  chain.activate("b")
  // What the coordinator does for a request that carries no `after`: read the tip, then target
  // tip + count. Two lanes sampling the same tip must cost one block, not two.
  const target = async (id: string, count: number) => chain.progress(id, await chain.block(), count)
  const [first, second] = await Promise.all([target("a", 1), target("b", 1)])
  assert.equal(mines, 1)
  assert.deepEqual(first, { block: 11 })
  assert.deepEqual(second, { block: 11 })
  // And a later request samples the new tip, so it still advances the chain.
  assert.deepEqual(await target("a", 1), { block: 12 })
  assert.equal(mines, 2)
})

test("a real transaction's progress satisfies a pending mining request", async () => {
  let mines = 0
  const chain = new ChainCoordinator(
    { block: async () => 15, mine: async () => void mines++, warp: async () => {} },
    0,
  )
  chain.activate("a")
  assert.deepEqual(await chain.progress("a", 10, 2), { block: 15 })
  assert.equal(mines, 0)
})

test("a jump suite that leaves releases the suites waiting at the shared jump", async () => {
  const warps: number[] = []
  const chain = new ChainCoordinator(
    { block: async () => 10, mine: async () => {}, warp: async (by) => void warps.push(by) },
    0,
  )
  chain.activate("a", true)
  chain.activate("b", true)
  chain.activate("ordinary")
  const jump = chain.jump("a", 3605)
  await new Promise(setImmediate)
  assert.deepEqual(warps, [])
  chain.beginDeactivate("b")
  assert.deepEqual(await jump, { block: 10 })
  assert.deepEqual(warps, [3605])
})

test("a suite moves the clock once", async () => {
  const chain = new ChainCoordinator(
    { block: async () => 10, mine: async () => {}, warp: async () => {} },
    0,
  )
  chain.activate("a", true)
  await chain.jump("a", 3605)
  await assert.rejects(chain.jump("a", 3605), /once/)
})

test("deactivation cancels pending progress", async () => {
  let releaseMine!: () => void
  let mineStarted!: () => void
  const mining = new Promise<void>((resolve) => (releaseMine = resolve))
  const started = new Promise<void>((resolve) => (mineStarted = resolve))
  const chain = new ChainCoordinator(
    {
      block: async () => 10,
      mine: async () => {
        mineStarted()
        await mining
      },
      warp: async () => {},
    },
    0,
  )
  const lifecycle = new SuiteLifecycle(chain)
  lifecycle.activate("ordinary")
  const progress = lifecycle.run("ordinary", () => chain.progress("ordinary", 10, 1))
  await started

  const progressFailure = assert.rejects(progress, /Inactive suite ordinary/)
  const deactivation = lifecycle.deactivate("ordinary")
  releaseMine()

  await progressFailure
  await deactivation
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

test("failed operations release the treasury nonce queue", async () => {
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

test("a handle is a registrable tag", () => {
  for (const id of ["pw", "pwfree", "pplaptop-roaming"]) {
    const handle = suiteHandle(id)
    assert.match(handle, /^[a-z0-9_-]+$/)
    assert.ok(handle.length <= 32)
  }
})

test("the canary is a strict subset of the shared suite", () => {
  const shared = expectedSuites("shared").map((suite) => suite.id)
  const canary = expectedSuites("canary").map((suite) => suite.id)
  assert.deepEqual(
    shared,
    manifest.filter((suite) => suite.phase === "ordinary").map((suite) => suite.id),
  )
  assert.ok(canary.length > 0 && canary.length < shared.length)
  assert.ok(canary.every((id) => shared.includes(id)))
  assert.ok(canary.every((id) => findSuite(id)!.canary))
})

test("only a chain running ahead of wall time is unsafe drift", () => {
  const now = 1_700_000_000
  assert.equal(assertSafeChainDrift(now - 6 * 3600, now), -6 * 3600)
  assert.equal(assertSafeChainDrift(now + 19 * 3600, now), 19 * 3600)
  assert.throws(
    () => assertSafeChainDrift(now + 20 * 3600 + 1, now),
    /Unsafe chain\/browser date drift/,
  )
})
