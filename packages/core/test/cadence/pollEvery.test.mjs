// pollEvery on a live network fires every interval whether the last run settled or not, as setInterval does; a
// signalled poll waits for each run, so a test world that signals a change sees what the poll did with it.
import assert from "node:assert/strict"
import { afterEach, test } from "node:test"
import {
  configurePolling,
  pollAfter,
  pollEvery,
  pollMark,
  wakePolls,
} from "../../dist/cadence/index.js"

const tick = (ms) => new Promise((done) => setTimeout(done, ms))
afterEach(() => configurePolling({}))

test("on a live network a slow run does not hold back the next", async () => {
  configurePolling({})
  let started = 0
  const stop = pollEvery(20, () => {
    started++
    return new Promise(() => {}) // never settles
  })
  await tick(110)
  stop()
  assert.ok(started >= 3, `started ${started} runs`)
})

test("a signalled poll runs again only once its run settles", async () => {
  configurePolling({ signalled: true })
  let started = 0
  let release
  const stop = pollEvery(20, () => {
    started++
    return new Promise((done) => (release = done))
  })
  wakePolls()
  await tick(10)
  wakePolls()
  await tick(10)
  assert.equal(started, 1)
  release()
  await tick(10)
  assert.equal(started, 2)
  stop()
})

test("a signalled pollAfter runs at once on a wake that came after its mark, before it began to wait", async () => {
  configurePolling({ signalled: true })
  const mark = pollMark()
  wakePolls()
  let ran = 0
  pollAfter(20, () => ran++, mark)
  pollAfter(20, () => ran++, pollMark())
  await tick(10)
  assert.equal(ran, 1)
})
