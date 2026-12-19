import assert from "node:assert/strict"
import { test } from "node:test"
import {
  CHECK_INTERVAL_MS,
  createAppUpdate,
  installedVersion,
  isOlder,
  minimumIn,
  type AppUpdateDeps,
} from "../../../src/logic/appUpdate/appUpdate.ts"

const URL = "https://api.example/v1/app/minimum-version"
const INSTALLED = "0.0.1+202612031200"

test("the installed version is the release and build the app reports", () => {
  assert.equal(installedVersion({ version: "0.0.1", build: "202612031200" }), INSTALLED)
  assert.equal(installedVersion({ version: "0.0.1", build: "" }), "0.0.1")
})

test("a lower release, or the same release with a lower build, is older", () => {
  const older: [string, string][] = [
    ["0.0.1+202612031200", "0.0.2"],
    ["0.9.9+202612031200", "1.0.0+1"],
    ["1.2.3", "1.10.0"],
    ["0.0.1+202612031159", "0.0.1+202612031200"],
    ["0.0.1+29409840", "0.0.1+29409841"],
    ["0.0.1+999", "0.0.1+1000"],
    [`0.0.1+${"9".repeat(15)}8`, `0.0.1+${"9".repeat(16)}`],
  ]
  for (const [installed, minimum] of older)
    assert.equal(isOlder(installed, minimum), true, `${installed} < ${minimum}`)
})

test("the same or a newer build is not older", () => {
  const notOlder: [string, string][] = [
    [INSTALLED, INSTALLED],
    ["0.0.1+202612031201", INSTALLED],
    ["0.0.2+1", INSTALLED],
    ["1.0.0", "0.9.9+999999999999"],
    ["1.10.0", "1.9.0"],
    // A bare minimum compares releases alone.
    [INSTALLED, "0.0.1"],
    ["0.0.1+1", "0.0.1"],
    // A minimum's build counts only against an installed build that names one.
    ["0.0.1", INSTALLED],
    // Leading zeros write the same numbers.
    ["0.0.1+0001000", "0.0.1+1000"],
    ["01.0.0", "1.0.0"],
  ]
  for (const [installed, minimum] of notOlder)
    assert.equal(isOlder(installed, minimum), false, `${installed} >= ${minimum}`)
})

test("a version it can't read is never older, whichever side it is", () => {
  const unreadable = [
    "",
    "dev",
    "v0.0.2",
    "0.0",
    "0.0.2.1",
    "0.0.2+",
    "0.0.2+abc",
    "0.0.2-rc.1",
    " 0.0.2",
    `0.0.2+${"9".repeat(17)}`,
  ]
  for (const text of unreadable) {
    assert.equal(isOlder(INSTALLED, text), false, `minimum ${JSON.stringify(text)}`)
    assert.equal(isOlder(text, "9.9.9"), false, `installed ${JSON.stringify(text)}`)
  }
})

test("the answer names a platform's minimum only as a string under its name", () => {
  assert.equal(minimumIn({ ios: "0.0.2", android: null }, "ios"), "0.0.2")
  assert.equal(minimumIn({ ios: "0.0.2", android: null }, "android"), undefined)
  for (const answer of [
    undefined,
    null,
    "0.0.2",
    2,
    [],
    ["0.0.2"],
    {},
    { ios: 2 },
    { ios: { min: "0.0.2" } },
    { iOS: "0.0.2" },
  ])
    assert.equal(minimumIn(answer, "ios"), undefined, JSON.stringify(answer))
})

type Reply =
  | { ok?: boolean; status?: number; body?: unknown; json?: () => Promise<unknown> }
  | Error
  | "never"

/** A check whose requests get `replies` in turn, on a clock the test moves. */
function harness(replies: Reply[], deps: Partial<AppUpdateDeps> = {}) {
  const clock = { now: 1_000_000 }
  const requests: { url: string; signal: AbortSignal; headers: Record<string, string> }[] = []
  const update = createAppUpdate({
    url: URL,
    platform: "ios",
    installed: INSTALLED,
    now: () => clock.now,
    timeoutMs: 20,
    fetch: (url, init) => {
      requests.push({ url, ...init })
      const reply = replies.shift() ?? new Error("no reply set")
      if (reply === "never") return new Promise(() => {})
      if (reply instanceof Error) return Promise.reject(reply)
      return Promise.resolve({
        ok: reply.ok ?? true,
        status: reply.status ?? 200,
        json: reply.json ?? (() => Promise.resolve(reply.body)),
      })
    },
    ...deps,
  })
  let changes = 0
  update.subscribe(() => changes++)
  return { update, requests, clock, changes: () => changes }
}

const block = { body: { ios: "0.0.2", android: null } }
const clear = { body: { ios: null, android: "9.9.9" } }

test("an answer above the running build blocks, and asks the build's own platform", async () => {
  const { update, requests, changes } = harness([block])
  await update.check()
  assert.equal(update.get(), true)
  assert.equal(changes(), 1)
  assert.equal(requests[0].url, URL)
  assert.equal(requests[0].headers.accept, "application/json")
})

test("Android reads its own minimum", async () => {
  const { update } = harness([{ body: { ios: null, android: "0.0.1+29409841" } }], {
    platform: "android",
    installed: "0.0.1+29409840",
  })
  await update.check()
  assert.equal(update.get(), true)
})

test("an answer at or below the running build lets the app in", async () => {
  for (const ios of [INSTALLED, "0.0.1", "0.0.1+202612031159", "0.0.0+999999999999"]) {
    const { update, changes } = harness([{ body: { ios } }])
    await update.check()
    assert.equal(update.get(), false, ios)
    assert.equal(changes(), 0, ios)
  }
})

test("every failed or unclear check lets the app in", async () => {
  const cases: [string, Reply][] = [
    ["network error", new TypeError("Network request failed")],
    ["server error", { ok: false, status: 500, body: { ios: "9.9.9" } }],
    ["not deployed yet", { ok: false, status: 404 }],
    ["not JSON", { json: () => Promise.reject(new SyntaxError("Unexpected token <")) }],
    ["no minimum", { body: { ios: null, android: null } }],
    ["empty answer", { body: {} }],
    ["undefined body", { body: undefined }],
    ["malformed minimum", { body: { ios: "next week" } }],
    ["minimum of another shape", { body: { ios: 2 } }],
    ["unknown shape", { body: ["9.9.9"] }],
    ["a bare string", { body: "9.9.9" }],
  ]
  for (const [name, reply] of cases) {
    const { update, changes } = harness([reply])
    await update.check()
    assert.equal(update.get(), false, name)
    assert.equal(changes(), 0, name)
  }
})

test("a request that never answers gives up after the timeout and blocks nothing", async () => {
  const { update, requests } = harness(["never"])
  const started = performance.now()
  await update.check()
  assert.ok(performance.now() - started < 1_000)
  assert.equal(update.get(), false)
  assert.equal(requests[0].signal.aborted, true)
})

test("a body that never arrives gives up after the timeout too", async () => {
  const { update } = harness([{ json: () => new Promise(() => {}) }])
  await update.check()
  assert.equal(update.get(), false)
})

test("without a URL, nothing is asked", async () => {
  const { update, requests } = harness([block], { url: undefined })
  await update.check()
  assert.equal(requests.length, 0)
  assert.equal(update.get(), false)
})

test("a check that runs takes the next one's place", async () => {
  const { update, requests } = harness([block, block])
  await Promise.all([update.check(), update.check()])
  assert.equal(requests.length, 1)
})

test("after an answer, the foreground asks again only once the interval has passed", async () => {
  const { update, requests, clock } = harness([clear, clear])
  await update.check()
  clock.now += CHECK_INTERVAL_MS - 1
  await update.check()
  assert.equal(requests.length, 1)
  clock.now += 1
  await update.check()
  assert.equal(requests.length, 2)
})

test("a failed check doesn't wait out the interval: the next return asks again", async () => {
  const { update, requests } = harness([new TypeError("Network request failed"), block])
  await update.check()
  await update.check()
  assert.equal(requests.length, 2)
  assert.equal(update.get(), true)
})

test("a blocked app asks on every return, and a lowered minimum lets it in", async () => {
  const { update, requests, changes } = harness([block, clear])
  await update.check()
  assert.equal(update.get(), true)
  await update.check()
  assert.equal(requests.length, 2)
  assert.equal(update.get(), false)
  assert.equal(changes(), 2)
})

test("a blocked app stays blocked through a failed check", async () => {
  const { update } = harness([
    block,
    new TypeError("Network request failed"),
    "never",
    { ok: false, status: 503 },
  ])
  for (let i = 0; i < 4; i++) await update.check()
  assert.equal(update.get(), true)
})

test("a listener stops hearing once it unsubscribes", async () => {
  const { update } = harness([block])
  let heard = 0
  update.subscribe(() => heard++)()
  await update.check()
  assert.equal(heard, 0)
})
