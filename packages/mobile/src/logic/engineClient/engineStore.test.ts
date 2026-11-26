import assert from "node:assert/strict"
import { test } from "node:test"
import { createEngineClient, type EngineNative } from "./engineClient.ts"

const signedIn = (address: string) => ({
  protocol: 3,
  build: "b",
  network: "sandbox",
  wallet: "ready",
  threads: true,
  prover: "native",
  account: { address, tag: "ana" },
})

/** The native module: `asked` lists each request, and `post` drives the page's events. */
function fakeNative() {
  const listeners: Record<string, (event: never) => void> = {}
  const asked: string[] = []
  const native: EngineNative = {
    start: () => Promise.resolve(null),
    request: (method, params) => (
      asked.push(`${method} ${params}`), Promise.resolve('{"ok":true,"value":null}')
    ),
    requestSigned: () => Promise.resolve('{"ok":true,"value":null}'),
    requestCreating: () => Promise.resolve('{"ok":true,"value":null}'),
    passkeyDomain: () => null,
    rememberedAccount: () => null,
    forgetRememberedAccount: () => {},
    signInWithPasskey: () => Promise.resolve(null),
    addListener(event: string, listener: (event: never) => void) {
      listeners[event] = listener
      return { remove() {} }
    },
  }
  const post = (event: string, body: object) => listeners[event]!(body as never)
  return { native, asked, post }
}

test("reads a Store the page posts, with its bigints whole, while something subscribes", () => {
  const { native, asked, post } = fakeNative()
  const client = createEngineClient(native)
  const running = client.store("running")
  assert.equal(client.store("running"), running)
  const heard: unknown[] = []
  const stop = running.subscribe(() => heard.push(running.get()))
  post("onStores", {
    values: JSON.stringify({ running: [{ amount: { $bigint: "12345678901234567890" } }] }),
  })
  stop()
  post("onStores", { values: JSON.stringify({ running: [] }) })
  assert.deepEqual(heard, [[{ amount: 12345678901234567890n }]])
  assert.deepEqual(asked, [
    'storeSubscribe {"id":"running","store":"running"}',
    'storeUnsubscribe {"id":"running"}',
  ])
})

test("subscribes again when another account opens, or a new page posts its account", () => {
  const { native, asked, post } = fakeNative()
  const client = createEngineClient(native)
  client.store("operations").subscribe(() => {})
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  post("onState", { state: null })
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  assert.equal(asked.filter((a) => a.startsWith("storeSubscribe")).length, 3)
})
