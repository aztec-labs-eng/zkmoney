import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngineClient, type EngineNative } from "./engineClient.ts"

const LOADING = { build: "b", network: "sandbox", wallet: "loading", threads: true }
const READY = { ...LOADING, wallet: "ready", store: "opfs" }

/** The native module, with the page's posts driven by the test. */
function fakeNative(last: object | null, reply: string | Error) {
  let post: (event: { state: string | null }) => void = () => {}
  const native: EngineNative = {
    start: () => Promise.resolve(last && JSON.stringify(last)),
    request: () => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply)),
    addListener(_event, listener) {
      post = listener
      return { remove() {} }
    },
  }
  return { native, post: (state: object | null) => post({ state: state && JSON.stringify(state) }) }
}

test("keeps one state object until the page posts the next, and none once its process ends", () => {
  const { native, post } = fakeNative(null, "null")
  const client = createEngineClient(native)
  const heard: unknown[] = []
  const stop = client.subscribe(() => heard.push(client.getState()))
  assert.equal(client.getState(), undefined)
  post(LOADING)
  assert.equal(client.getState(), heard[0])
  post(READY)
  post(null)
  stop()
  post(LOADING)
  assert.deepEqual(heard, [LOADING, READY, undefined])
})

test("start takes the state a running page posted before the app listened", async () => {
  const reloaded = createEngineClient(fakeNative(READY, "null").native)
  await reloaded.start()
  assert.deepEqual(reloaded.getState(), READY)

  const { native, post } = fakeNative(LOADING, "null")
  const current = createEngineClient(native)
  post(READY)
  await current.start()
  assert.deepEqual(current.getState(), READY)
})

test("a request returns the page's reply, and a page that cannot answer is not ready", async () => {
  const answered = createEngineClient(fakeNative(null, '{"ok":true,"value":7}').native)
  assert.deepEqual(await answered.request("blockNumber", null), { ok: true, value: 7 })

  const silent = createEngineClient(fakeNative(null, new Error("no page")).native)
  const reply = await silent.request("blockNumber", null)
  assert.equal(!reply.ok && reply.failure.code, "wallet.notReady")
})
