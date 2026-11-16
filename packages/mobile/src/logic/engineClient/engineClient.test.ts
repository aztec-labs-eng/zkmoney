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

test("only a confirmed payment goes the way that lets the passkey sign", async () => {
  const client = createEngineClient(fakeNative(null, null).native)
  const payment = { amount: "5.00", tag: "bob" }
  assert.deepEqual(await client.requestSigned("send", payment), { ok: true, value: "signed send" })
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

const SIGNED_IN = { ...READY, account: { address: "0x1" } }

/** The page's posts, with the app's sign-out request where it falls among them. */
const sessions: [what: string, steps: (object | null | "signOut")[], ended: boolean][] = [
  ["a first launch", [LOADING, READY], false],
  ["a page lost before a sign-in", [READY, null, LOADING, READY], false],
  ["a page lost while signed in", [SIGNED_IN, null, LOADING, READY], true],
  ["a log out", [SIGNED_IN, "signOut", LOADING, READY], false],
  ["a page lost during a log out", [SIGNED_IN, "signOut", SIGNED_IN, null, LOADING, READY], false],
  ["a lost page and a new sign-in", [SIGNED_IN, null, READY, SIGNED_IN], false],
  [
    "a log out, a new sign-in and a lost page",
    [SIGNED_IN, "signOut", READY, SIGNED_IN, null],
    true,
  ],
]

for (const [what, steps, ended] of sessions) {
  test(`after ${what}, the session ${ended ? "ended" : "did not end"}`, async () => {
    const { native, post } = fakeNative(null, null)
    const client = createEngineClient(native)
    for (const step of steps) {
      if (step === "signOut") await client.request("signOut", null)
      else post(step)
    }
    assert.equal(client.sessionEnded(), ended)
  })
}
