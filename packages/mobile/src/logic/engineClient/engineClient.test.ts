import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngineClient, type EngineNative } from "./engineClient.ts"

const LOADING = {
  protocol: 1,
  build: "b",
  network: "sandbox",
  wallet: "loading",
  threads: true,
  prover: "wasm",
}
const READY = { ...LOADING, wallet: "ready", store: "opfs" }

/** The native module, with the page's posts driven by the test. `reply` answers every call. */
function fakeNative(last: object | null, reply: string | null | Error) {
  let post: (event: { state: string | null }) => void = () => {}
  const answer = () => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply))
  const native: EngineNative = {
    start: () => Promise.resolve(last && JSON.stringify(last)),
    // Each echoes which native call ran, so a request sent the wrong way shows.
    request: (method) => answer().then((text) => text ?? `{"ok":true,"value":"plain ${method}"}`),
    requestSigned: (method) =>
      answer().then((text) => text ?? `{"ok":true,"value":"signed ${method}"}`),
    requestCreating: (method) =>
      answer().then((text) => text ?? `{"ok":true,"value":"creating ${method}"}`),
    passkeyDomain: () => null,
    signInWithPasskey: answer,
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

test("only a confirmed payment or sign-up goes the way that lets iOS sign or create", async () => {
  const client = createEngineClient(fakeNative(null, null).native)
  const payment = { amount: "5.00", tag: "bob" }
  assert.deepEqual(await client.requestSigned("send", payment), { ok: true, value: "signed send" })
  assert.deepEqual(await client.requestCreating("createPasskey", { name: "ada" }), {
    ok: true,
    value: "creating createPasskey",
  })
  assert.deepEqual(await client.request("findTag", { tag: "bob" }), {
    ok: true,
    value: "plain findTag",
  })

  const silent = createEngineClient(fakeNative(null, new Error("no page")).native)
  const reply = await silent.requestSigned("send", payment)
  assert.equal(!reply.ok && reply.failure.code, "wallet.notReady")
})

test("a passkey sign-in gives the page's reply, and nothing for a dismissed sheet", async () => {
  const signedIn = createEngineClient(
    fakeNative(null, '{"ok":true,"value":{"address":"0x1"}}').native,
  )
  assert.deepEqual(await signedIn.signInWithPasskey(), { ok: true, value: { address: "0x1" } })

  const dismissed = createEngineClient(fakeNative(null, null).native)
  assert.equal(await dismissed.signInWithPasskey(), undefined)
})

test("a failed passkey sign-in blames the passkey while the page runs, and the page once it is gone", async () => {
  const { native, post } = fakeNative(null, new Error("not associated"))
  const client = createEngineClient(native)
  post(READY)
  const refused = await client.signInWithPasskey()
  assert.equal(refused && !refused.ok && refused.failure.code, "account.unlockFailed")
  post(null)
  const gone = await client.signInWithPasskey()
  assert.equal(gone && !gone.ok && gone.failure.code, "wallet.notReady")
})

test("the withdraw flow keeps its newest revision, whether a reply or a post brings it", async () => {
  const flow = (flowId: string, revision: number) => ({ flowId, revision, step: "amount" })
  const withFlow = (f: object) => ({
    ...READY,
    account: { address: "0x1", withdraw: { methods: { fresh: false, bridge: [] }, flow: f } },
  })
  let reply = flow("a", 3)
  const { native, post } = fakeNative(null, null)
  native.request = () => Promise.resolve(JSON.stringify({ ok: true, value: reply }))
  const client = createEngineClient(native)
  const shown = () => client.getState()?.account?.withdraw?.flow
  const event = () => client.request("withdrawEvent", { flowId: "a", event: { type: "max" } })

  post(withFlow(flow("a", 4)))
  await event()
  assert.deepEqual(shown(), flow("a", 4), "an older reply leaves the newer post")
  reply = flow("a", 6)
  await event()
  assert.deepEqual(shown(), flow("a", 6), "a newer reply replaces the post")
  post(withFlow(flow("a", 5)))
  assert.deepEqual(shown(), flow("a", 6), "an older post keeps the newer reply")
  post(withFlow(flow("b", 1)))
  assert.deepEqual(shown(), flow("b", 1), "another flow's post replaces it")
  reply = flow("a", 9)
  await event()
  assert.deepEqual(shown(), flow("b", 1), "a reply for a replaced flow is dropped")
})

test("the move flow keeps its newest revision, and leaves the withdraw flow to its own", async () => {
  const flow = (flowId: string, revision: number) => ({ flowId, revision, step: "amount" })
  const savings = { available: true, hydrated: true, decimals: 18, lines: [] }
  const withFlows = (move: object, withdraw = flow("w", 2)) => ({
    ...READY,
    account: {
      address: "0x1",
      savings: { ...savings, move: { flow: move } },
      withdraw: { methods: { fresh: false, bridge: [] }, flow: withdraw },
    },
  })
  let reply = flow("a", 3)
  const { native, post } = fakeNative(null, null)
  native.request = () => Promise.resolve(JSON.stringify({ ok: true, value: reply }))
  const client = createEngineClient(native)
  const shown = () => client.getState()?.account?.savings?.move?.flow
  const event = () => client.request("moveEvent", { flowId: "a", event: { type: "max" } })

  post(withFlows(flow("a", 4)))
  await event()
  assert.deepEqual(shown(), flow("a", 4), "an older reply leaves the newer post")
  reply = flow("a", 6)
  await event()
  assert.deepEqual(shown(), flow("a", 6), "a newer reply replaces the post")
  post(withFlows(flow("a", 5), flow("w", 3)))
  assert.deepEqual(shown(), flow("a", 6), "an older post keeps the newer reply")
  assert.deepEqual(
    client.getState()?.account?.withdraw?.flow,
    flow("w", 3),
    "and takes the withdraw flow",
  )
  post(withFlows(flow("b", 1)))
  assert.deepEqual(shown(), flow("b", 1), "another flow's post replaces it")
  reply = flow("a", 9)
  await event()
  assert.deepEqual(shown(), flow("b", 1), "a reply for a replaced flow is dropped")
})
