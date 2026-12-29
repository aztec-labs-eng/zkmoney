import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createEngineClient,
  type EngineNative,
  PROTOCOL,
} from "../../../src/logic/engineClient/engineClient.ts"

const signedIn = (address: string) => ({
  protocol: PROTOCOL,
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
    requestPhoneKey: () => Promise.resolve('{"ok":true,"value":null}'),
    phoneKeyAvailable: () => false,
    requestBackupPasskey: () => Promise.resolve('{"ok":true,"value":null}'),
    backupPasskeyPlaces: () => [],
    passkeyDomain: () => null,
    rememberedAccounts: () => "[]",
    forgetRememberedAccount: () => {},
    securityKeyPasskeys: () => [],
    rememberRegistered: () => {},
    signInWithPasskey: () => Promise.resolve(null),
    phoneKeySignIns: () => Promise.resolve("[]"),
    signInWithPhoneKey: () => Promise.resolve(null),
    keepsAccount: () => false,
    unlockMethod: () => null,
    openKeptAccount: () => Promise.resolve({ outcome: "none" as const }),
    addListener(event: string, listener: (event: never) => void) {
      listeners[event] = listener
      return { remove() {} }
    },
  }
  const post = (event: string, body: object) => listeners[event]!(body as never)
  return { native, asked, post }
}

test("reads a Store the page posts, with its bigints whole and null as empty, while something subscribes", () => {
  const { native, asked, post } = fakeNative()
  const client = createEngineClient(native)
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  asked.length = 0
  const run = client.store("paymentRun")
  assert.equal(client.store("paymentRun"), run)
  const heard: unknown[] = []
  const stop = run.subscribe(() => heard.push(run.get()))
  post("onStores", {
    values: JSON.stringify({ paymentRun: { amount: { $bigint: "12345678901234567890" } } }),
  })
  post("onStores", { values: JSON.stringify({ paymentRun: null }) })
  stop()
  post("onStores", { values: JSON.stringify({ paymentRun: {} }) })
  assert.deepEqual(heard, [{ amount: 12345678901234567890n }, undefined])
  assert.deepEqual(asked, [
    'storeSubscribe {"id":"paymentRun","store":"paymentRun"}',
    'storeUnsubscribe {"id":"paymentRun"}',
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
  assert.equal(asked.filter((a) => a.startsWith('storeSubscribe {"id":"operations"')).length, 2)
})

test("follows the page's own Store before any sign-in, and keeps it through one", () => {
  const { native, asked, post } = fakeNative()
  const client = createEngineClient(native)
  const claim = client.store("linkClaim")
  const heard: unknown[] = []
  claim.subscribe(() => heard.push(claim.get()))
  assert.equal(asked.length, 0)
  const signedOut = { ...signedIn("0x1"), account: undefined }
  post("onState", { state: JSON.stringify(signedOut) })
  post("onStores", { values: JSON.stringify({ linkClaim: { id: "l1" } }) })
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  post("onState", { state: null })
  assert.deepEqual(heard, [{ id: "l1" }, undefined])
  assert.deepEqual(
    asked.filter((a) => a.startsWith('storeSubscribe {"id":"linkClaim"')),
    ['storeSubscribe {"id":"linkClaim","store":"linkClaim"}'],
  )
})

test("shows the account with the activity, contacts, chats, notifications, Savings and Invest the page posts for it", () => {
  const { native, asked, post } = fakeNative()
  const client = createEngineClient(native)
  assert.deepEqual(asked, [])
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  assert.deepEqual(asked.sort(), [
    'storeSubscribe {"id":"activity","store":"activity"}',
    'storeSubscribe {"id":"chats","store":"chats"}',
    'storeSubscribe {"id":"contacts","store":"contacts"}',
    'storeSubscribe {"id":"invest","store":"invest"}',
    'storeSubscribe {"id":"notifications","store":"notifications"}',
    'storeSubscribe {"id":"savings","store":"savings"}',
  ])
  assert.deepEqual(client.getState()?.account, { address: "0x1", tag: "ana" })
  const activity = { items: [], complete: true }
  const contacts = { all: [], recent: [], complete: true }
  const chats = { byTag: {}, nonContact: [], complete: true }
  const notifications = { items: [] }
  const savings = { shown: true, complete: true, lines: [] }
  const invest = { available: true, complete: true, failed: false, lines: [] }
  post("onStores", {
    values: JSON.stringify({ activity, contacts, chats, notifications, savings, invest }),
  })
  const shown = client.getState()
  assert.deepEqual(shown?.account, {
    address: "0x1",
    tag: "ana",
    activity,
    contacts,
    chats,
    notifications,
    savings,
    invest,
  })
  assert.equal(client.getState(), shown)
  post("onState", { state: JSON.stringify(signedIn("0x2")) })
  assert.deepEqual(client.getState()?.account, { address: "0x2", tag: "ana" })
})

test("asks again with the next state for a Store whose subscribe failed", async () => {
  const { native, asked, post } = fakeNative()
  let refuse = true
  const request = native.request
  native.request = (method, params) =>
    refuse
      ? (asked.push(`${method} ${params}`), Promise.resolve('{"ok":false}'))
      : request(method, params)
  createEngineClient(native)
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  await new Promise((resolve) => setTimeout(resolve))
  refuse = false
  asked.length = 0
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  assert.deepEqual(asked.sort(), [
    'storeSubscribe {"id":"activity","store":"activity"}',
    'storeSubscribe {"id":"chats","store":"chats"}',
    'storeSubscribe {"id":"contacts","store":"contacts"}',
    'storeSubscribe {"id":"invest","store":"invest"}',
    'storeSubscribe {"id":"notifications","store":"notifications"}',
    'storeSubscribe {"id":"savings","store":"savings"}',
  ])
})

test("empties every Store when the account signs out or another opens", () => {
  const { native, post } = fakeNative()
  const client = createEngineClient(native)
  const run = client.store("paymentRun")
  const heard: unknown[] = []
  run.subscribe(() => heard.push(run.get()))
  post("onState", { state: JSON.stringify(signedIn("0x1")) })
  post("onStores", { values: JSON.stringify({ paymentRun: { amount: "1" } }) })
  post("onState", { state: JSON.stringify(signedIn("0x2")) })
  post("onStores", { values: JSON.stringify({ paymentRun: { amount: "2" } }) })
  post("onState", { state: null })
  assert.deepEqual(heard, [{ amount: "1" }, undefined, { amount: "2" }, undefined])
})

test("applies a whole batch before any listener reads it", () => {
  const { native, post } = fakeNative()
  const client = createEngineClient(native)
  const run = client.store("paymentRun")
  const operations = client.store("operations")
  const seen: unknown[] = []
  run.subscribe(() => seen.push([run.get(), operations.get()]))
  operations.subscribe(() => {})
  post("onStores", {
    values: JSON.stringify({ paymentRun: { amount: "1" }, operations: { records: [] } }),
  })
  assert.deepEqual(seen, [[{ amount: "1" }, { records: [] }]])
})
