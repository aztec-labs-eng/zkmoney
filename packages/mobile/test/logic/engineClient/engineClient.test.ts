import assert from "node:assert/strict"
import { test } from "node:test"
import {
  createEngineClient,
  type EngineNative,
  type KeptMiss,
  type UnlockMethod,
  PROTOCOL,
} from "../../../src/logic/engineClient/engineClient.ts"

const LOADING = {
  protocol: PROTOCOL,
  build: "b",
  network: "sandbox",
  wallet: "loading",
  threads: true,
  prover: "wasm",
}
const READY = { ...LOADING, wallet: "ready", store: "opfs" }

/**
 * The native module, with the page's posts driven by the test. `reply` answers every call, and
 * `calls` lists the start and the passkey asks in the order they ran.
 */
function fakeNative(last: object | null, reply: string | null | Error, remembered = "[]") {
  let post: (event: { state: string | null }) => void = () => {}
  const calls: string[] = []
  const answer = () => (reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply))
  const phone = {
    remembered,
    kept: false,
    /** The passkey ids of the remembered accounts whose phone key can log in, as JSON. */
    phoneKeys: "[]",
    method: null as UnlockMethod | null,
    /** How the person answered Face ID, when it didn't open the account. */
    missed: undefined as KeptMiss | undefined,
    /** The passkeys the phone saw on a security key. */
    onKey: [] as string[],
  }
  const native: EngineNative = {
    start: () => (calls.push("start"), Promise.resolve(last && JSON.stringify(last))),
    // Each echoes which native call ran, so a request sent the wrong way shows.
    request: (method) => answer().then((text) => text ?? `{"ok":true,"value":"plain ${method}"}`),
    requestSigned: (method) =>
      answer().then((text) => text ?? `{"ok":true,"value":"signed ${method}"}`),
    requestCreating: (method) =>
      answer().then((text) => text ?? `{"ok":true,"value":"creating ${method}"}`),
    requestPhoneKey: (method) =>
      answer().then((text) => text ?? `{"ok":true,"value":"phone key ${method}"}`),
    phoneKeyAvailable: () => true,
    requestBackupPasskey: (method) =>
      answer().then((text) => text ?? `{"ok":true,"value":"backup passkey ${method}"}`),
    backupPasskeyPlaces: () => ["manager"],
    passkeyDomain: () => null,
    rememberedAccounts: () => phone.remembered,
    forgetRememberedAccount(credentialId) {
      const accounts = JSON.parse(phone.remembered) as { credentialId: string }[]
      phone.remembered = JSON.stringify(accounts.filter((a) => a.credentialId !== credentialId))
    },
    securityKeyPasskeys: () => phone.onKey,
    rememberRegistered(tag) {
      const accounts = JSON.parse(phone.remembered) as { tag: string; registering?: true }[]
      phone.remembered = JSON.stringify(
        accounts.map(({ registering, ...account }) =>
          account.tag === tag ? account : { ...account, ...(registering && { registering }) },
        ),
      )
    },
    signInWithPasskey: (credentialId) => (calls.push(`ask ${credentialId}`), answer()),
    phoneKeySignIns: () => Promise.resolve(phone.phoneKeys),
    signInWithPhoneKey: (credentialId) => (calls.push(`phone key ${credentialId}`), answer()),
    keepsAccount: () => phone.kept,
    unlockMethod: () => phone.method,
    openKeptAccount() {
      calls.push("open kept")
      if (phone.missed) return Promise.resolve({ outcome: phone.missed })
      return answer().then((text) =>
        text === null ? { outcome: "none" as const } : { outcome: "opened" as const, reply: text },
      )
    },
    addListener(event: string, listener: (event: never) => void) {
      if (event === "onState") post = listener as typeof post
      return { remove() {} }
    },
  }
  return {
    native,
    calls,
    phone,
    post: (state: object | null) => post({ state: state && JSON.stringify(state) }),
  }
}

/** A native rejection with Expo's code. */
const coded = (code: string) => Object.assign(new Error(code), { code })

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

test("start asks the native module again after a start that failed, and once more only then", async () => {
  const { native, calls } = fakeNative(null, "null")
  let refuse = true
  const start = native.start
  native.start = () =>
    refuse ? (calls.push("start"), Promise.reject(coded("WalletEngineNoWindow"))) : start()
  const client = createEngineClient(native)
  await assert.rejects(client.start(), { code: "WalletEngineNoWindow" })
  refuse = false
  await Promise.all([client.start(), client.start()])
  await client.start()
  assert.deepEqual(calls, ["start", "start"])
})

test("a request returns the page's reply, a page that cannot answer is not ready, and one that went away is lost", async () => {
  const answered = createEngineClient(fakeNative(null, '{"ok":true,"value":7}').native)
  assert.deepEqual(await answered.request("blockNumber", null), { ok: true, value: 7 })

  const silent = createEngineClient(fakeNative(null, coded("WalletEnginePageNotLoaded")).native)
  const reply = await silent.request("blockNumber", null)
  assert.equal(!reply.ok && reply.failure.code, "wallet.notReady")
  const unstarted = createEngineClient(
    fakeNative(null, coded("ERR_WALLET_ENGINE_NOT_STARTED")).native,
  )
  const early = await unstarted.request("blockNumber", null)
  assert.equal(!early.ok && early.failure.code, "wallet.notReady")

  // The page took the paylink, and went away before it replied: the paylink may still go.
  const gone = createEngineClient(fakeNative(null, coded("WalletEnginePageLost")).native)
  const paid = await gone.requestSigned("createPaylink", { amount: "5.00" })
  assert.equal(!paid.ok && paid.failure.code, "wallet.lost")
})

test("only a confirmed payment, sign-up or second key goes the way that lets iOS sign or create", async () => {
  const client = createEngineClient(fakeNative(null, null).native, { multiPasskey: true })
  const payment = { amount: "5.00", tag: "bob" }
  assert.deepEqual(await client.requestSigned("send", payment), { ok: true, value: "signed send" })
  assert.deepEqual(await client.requestCreating("createPasskey", { name: "ada" }), {
    ok: true,
    value: "creating createPasskey",
  })
  assert.deepEqual(await client.requestPhoneKey("signUpAction", { action: "phoneKey" }), {
    ok: true,
    value: "phone key signUpAction",
  })
  assert.equal(client.phoneKeyAvailable(), true)
  const backup = { action: "backupPasskey", where: "manager" } as const
  assert.deepEqual(await client.requestBackupPasskey("signUpAction", backup), {
    ok: true,
    value: "backup passkey signUpAction",
  })
  assert.deepEqual(client.backupPasskeyPlaces(), ["manager"])
  assert.deepEqual(await client.request("findTag", { tag: "bob" }), {
    ok: true,
    value: "plain findTag",
  })

  const silent = createEngineClient(fakeNative(null, coded("WalletEnginePageNotLoaded")).native)
  const reply = await silent.requestSigned("send", payment)
  assert.equal(!reply.ok && reply.failure.code, "wallet.notReady")
})

test("production's client sends none of the multi-passkey flow's requests, and makes no phone key", async () => {
  const { native } = fakeNative(null, null)
  /** Each request and phone read that reached the native module. */
  const reached: string[] = []
  const client = createEngineClient(
    {
      ...native,
      request: (method, params) => (reached.push(method), native.request(method, params)),
      requestSigned: (method, params) => (
        reached.push(method), native.requestSigned(method, params)
      ),
      requestPhoneKey: (method, params) => (
        reached.push(method), native.requestPhoneKey(method, params)
      ),
      phoneKeyAvailable: () => (reached.push("phoneKeyAvailable"), true),
      requestBackupPasskey: (method, params) => (
        reached.push(method), native.requestBackupPasskey(method, params)
      ),
      backupPasskeyPlaces: () => (reached.push("backupPasskeyPlaces"), ["manager"]),
    },
    { multiPasskey: false },
  )
  assert.equal(client.phoneKeyAvailable(), false)
  assert.deepEqual(client.backupPasskeyPlaces(), [])
  const refused = [
    await client.requestPhoneKey("signUpAction", { action: "phoneKey" }),
    await client.requestBackupPasskey("signUpAction", {
      action: "backupPasskey",
      where: "manager",
    }),
    await client.request("signUpAction", { action: "skip" }),
    await client.request("accountProtection", null),
    await client.request("keyAdd", { action: "start" }),
    await client.requestPhoneKey("keyAddCreate", { key: "phoneKey" }),
    await client.requestSigned("keyAddSign", { step: "approve" }),
  ]
  assert.deepEqual(
    refused.map((reply) => !reply.ok && reply.failure.code),
    Array(refused.length).fill("invariant"),
  )
  assert.deepEqual(reached, [])
  assert.deepEqual(await client.request("findTag", { tag: "bob" }), {
    ok: true,
    value: "plain findTag",
  })
})

test("a request the native module refused keeps its own code, never the wallet still starting", async () => {
  const failure = async (error: Error) => {
    const reply = await createEngineClient(fakeNative(null, error).native).request(
      "blockNumber",
      null,
    )
    return !reply.ok && reply.failure.code
  }
  assert.equal(await failure(coded("WalletEngineRefused")), "native.refused")
  // iOS's code, which expo-modules derives from the module's name for the error.
  assert.equal(await failure(coded("ERR_WALLET_ENGINE_NO_WINDOW")), "native.noWindow")
  assert.equal(await failure(coded("ERR_WALLET_ENGINE_PASSKEY_ANSWER")), "native.passkeyAnswer")
  assert.equal(await failure(new Error("the Keychain refused")), "native.failed")
})

test("Report asks the page's sendReport, and a page that cannot answer leaves it unsent", async () => {
  const { native } = fakeNative(null, '{"ok":true,"value":true}')
  const asked: [string, unknown][] = []
  const client = createEngineClient({
    ...native,
    request: (method, params) => (
      asked.push([method, JSON.parse(params)]), native.request(method, params)
    ),
  })
  await client.reports.send({ code: "tx.failed", report: "r-1" }, "The payment didn't go through.")
  assert.deepEqual(asked, [
    ["sendReport", { failure: "r-1", title: "The payment didn't go through." }],
  ])
  assert.equal(client.reports.status("r-1"), "sent")

  const silent = createEngineClient(fakeNative(null, new Error("no page")).native)
  await silent.reports.send({ code: "tx.failed", report: "r-1" }, "The payment didn't go through.")
  assert.equal(silent.reports.status("r-1"), "unsent")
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

test("a passkey sign-in starts the page first, and asks for the passkey it is given", async () => {
  const { native, calls } = fakeNative(null, '{"ok":true,"value":{"address":"0x1"}}')
  const client = createEngineClient(native)
  await client.signInWithPasskey("bWF5YQ")
  await client.start()
  await client.signInWithPasskey()
  assert.deepEqual(calls, ["start", "ask bWF5YQ", "ask null"])
})

test("the phone keys that can log in are the phone's, and none in a build without the multi-passkey flow", async () => {
  const { native, phone } = fakeNative(null, null)
  const multi = createEngineClient(native, { multiPasskey: true })
  phone.phoneKeys = '["bWF5YQ", 3, "", null]'
  assert.deepEqual(await multi.phoneKeySignIns(), ["bWF5YQ"])
  assert.deepEqual(await createEngineClient(native).phoneKeySignIns(), [])
  phone.phoneKeys = "not JSON"
  assert.deepEqual(await multi.phoneKeySignIns(), [])
  native.phoneKeySignIns = () => Promise.reject(new Error("the Keychain refused"))
  assert.deepEqual(await multi.phoneKeySignIns(), [])
})

test("a phone key's log-in starts the page, asks for the account's key and gives the page's reply", async () => {
  const { native, calls } = fakeNative(null, '{"ok":true,"value":{"address":"0x1","tag":"ada"}}')
  const client = createEngineClient(native, { multiPasskey: true })
  assert.deepEqual(await client.signInWithPhoneKey("bWF5YQ"), {
    ok: true,
    value: { address: "0x1", tag: "ada" },
  })
  assert.deepEqual(calls, ["start", "phone key bWF5YQ"])

  const closed = createEngineClient(fakeNative(null, null).native, { multiPasskey: true })
  assert.equal(await closed.signInWithPhoneKey("bWF5YQ"), undefined)
})

test("a page's refusal of a phone key is the phone key's, and a network out of reach stays one", async () => {
  const replying = (failure: object) =>
    createEngineClient(fakeNative(null, JSON.stringify({ ok: false, failure })).native, {
      multiPasskey: true,
    }).signInWithPhoneKey("bWF5YQ")
  const refusal = { name: "passkey.noWallet", message: "No wallet for this passkey" }
  assert.deepEqual(await replying({ code: "passkey.noWallet", refusal, report: "r1" }), {
    ok: false,
    failure: { code: "phoneKey.refused", report: "r1" },
  })
  for (const code of ["account.unlockFailed", "identity.unverified", "passkey.ambiguous"]) {
    const refused = await replying({ code })
    assert.equal(refused && !refused.ok && refused.failure.code, "phoneKey.refused")
  }
  const unreachable = { code: "account.unlockFailed", unreachable: true }
  assert.deepEqual(await replying(unreachable), { ok: false, failure: unreachable })
  const held = { code: "backupPasskey.attemptPending" }
  assert.deepEqual(await replying(held), { ok: false, failure: held })
})

test("a phone key that no longer opens, is gone or can't be checked now says which", async () => {
  const failure = async (thrown: Error) => {
    const native = fakeNative(null, thrown).native
    const reply = await createEngineClient(native, { multiPasskey: true }).signInWithPhoneKey("a")
    return reply && !reply.ok && reply.failure.code
  }
  assert.equal(await failure(coded("WalletEnginePhoneKeyInvalidated")), "phoneKey.invalidated")
  assert.equal(await failure(coded("WalletEnginePhoneKeyMissing")), "phoneKey.missing")
  assert.equal(await failure(coded("WalletEnginePhoneKeyCheck")), "phoneKey.unavailable")
  assert.equal(await failure(coded("WalletEnginePageNotLoaded")), "wallet.notReady")
  assert.equal(await failure(coded("WalletEnginePageLost")), "wallet.lost")
})

test("a phone that failed to ask for its phone key, with the page up, leaves the key offered", async () => {
  const { native, post } = fakeNative(null, new Error("no window"))
  const client = createEngineClient(native, { multiPasskey: true })
  post(READY)
  const reply = await client.signInWithPhoneKey("bWF5YQ")
  assert.equal(reply && !reply.ok && reply.failure.code, "phoneKey.unavailable")
})

test("a build without the multi-passkey flow asks for no phone key", async () => {
  const { native, calls } = fakeNative(null, '{"ok":true,"value":{"address":"0x1"}}')
  const reply = await createEngineClient(native).signInWithPhoneKey("bWF5YQ")
  assert.equal(reply && !reply.ok && reply.failure.code, "invariant")
  assert.deepEqual(calls, [])
})

test("a kept account opens with Face ID, and nothing opens when the phone keeps none", async () => {
  const { native, calls, phone } = fakeNative(
    null,
    '{"ok":true,"value":{"address":"0x1","tag":"ada"}}',
  )
  const client = createEngineClient(native)
  assert.equal(client.keepsAccount(), false)
  phone.kept = true
  assert.equal(client.keepsAccount(), true)
  assert.deepEqual(await client.openKeptAccount(), {
    outcome: "opened",
    reply: { ok: true, value: { address: "0x1", tag: "ada" } },
  })
  assert.deepEqual(calls, ["start", "open kept"])

  const none = createEngineClient(fakeNative(null, null).native)
  assert.deepEqual(await none.openKeptAccount(), { outcome: "none" })
})

test("a closed Face ID, a choice of the passkey and a key that no longer opens say so", async () => {
  const { native, phone } = fakeNative(null, null)
  const client = createEngineClient(native)
  for (const missed of ["cancelled", "fallback", "invalidated"] as const) {
    phone.missed = missed
    assert.deepEqual(await client.openKeptAccount(), { outcome: missed })
  }
})

test("a kept account the phone could not hand over is a reply, never a rejection", async () => {
  const failure = async (reply: Error) => {
    const opening = await createEngineClient(fakeNative(null, reply).native).openKeptAccount()
    return opening.outcome === "opened" && !opening.reply.ok && opening.reply.failure.code
  }
  assert.equal(await failure(coded("WalletEnginePageNotLoaded")), "wallet.notReady")
  assert.equal(await failure(new Error("the Keychain refused")), "wallet.notReady")
})

test("the phone's Face ID, Touch ID or fingerprint is read each time it is asked", () => {
  const { native, phone } = fakeNative(null, null)
  const client = createEngineClient(native)
  assert.equal(client.unlockMethod(), undefined)
  phone.method = { kind: "faceID", ready: false }
  assert.deepEqual(client.unlockMethod(), { kind: "faceID", ready: false })
})

test("a sign-in names a phone with no passkey, one with no screen lock, and a page that did not load in time", async () => {
  const none = createEngineClient(fakeNative(null, coded("WalletEngineNoPasskey")).native)
  const noPasskey = await none.signInWithPasskey()
  assert.equal(noPasskey && !noPasskey.ok && noPasskey.failure.code, "passkey.none")

  const unlocked = createEngineClient(fakeNative(null, coded("WalletEngineNoScreenLock")).native)
  const noScreenLock = await unlocked.signInWithPasskey()
  assert.equal(
    noScreenLock && !noScreenLock.ok && noScreenLock.failure.code,
    "passkey.noScreenLock",
  )
  assert.equal(noScreenLock && !noScreenLock.ok && noScreenLock.failure.report, undefined)

  const { native, post } = fakeNative(null, coded("WalletEnginePageNotLoaded"))
  const late = createEngineClient(native)
  post(LOADING)
  const notLoaded = await late.signInWithPasskey()
  assert.equal(notLoaded && !notLoaded.ok && notLoaded.failure.code, "wallet.notReady")
})

test("a passkey iOS refused before any sheet names why, in a sign-in and in a sign-up", async () => {
  const native = fakeNative(null, coded("WalletEnginePasskeyUnverified")).native
  const client = createEngineClient(native)
  const signIn = await client.signInWithPasskey()
  assert.equal(signIn && !signIn.ok && signIn.failure.code, "passkey.unverified")
  assert.equal(signIn && !signIn.ok && signIn.failure.report, undefined)
  const signUp = await client.requestCreating("signUp", null)
  assert.equal(!signUp.ok && signUp.failure.code, "passkey.unverified")
  assert.equal(!signUp.ok && signUp.failure.report, undefined)
})

test("the page counts a sign-in iOS refused that way once it has posted a state, by how it asked", async () => {
  const { native, post } = fakeNative(null, coded("WalletEnginePasskeyUnverified"))
  const counted: string[] = []
  // The first page can't take the count, as a page that has not loaded can't.
  let loaded = false
  const client = createEngineClient({
    ...native,
    request: (method, params) => {
      counted.push(`${method} ${params}`)
      if (loaded) return Promise.resolve('{"ok":true,"value":true}')
      loaded = true
      return Promise.reject(coded("WalletEnginePageNotLoaded"))
    },
  })
  await client.signInWithPasskey("bWF5YQ")
  assert.deepEqual(counted, [])
  post(LOADING)
  await new Promise((resolve) => setImmediate(resolve))
  post(READY)
  post(READY)
  await client.signInWithPasskey()
  assert.deepEqual(counted, [
    'reportPasskeyUnverified {"method":"pinned"}',
    'reportPasskeyUnverified {"method":"pinned"}',
    'reportPasskeyUnverified {"method":"chooser"}',
  ])
})

test("the page counts no sign-in iOS refused for another reason", async () => {
  const { native, post } = fakeNative(null, coded("WalletEngineNoPasskey"))
  const counted: string[] = []
  const client = createEngineClient({
    ...native,
    request: (method) => (counted.push(method), Promise.resolve('{"ok":true,"value":true}')),
  })
  post(READY)
  await client.signInWithPasskey()
  assert.deepEqual(counted, [])
})

test("the accounts the phone remembers are there from the start, and follow each sign-in", async () => {
  const maya = { tag: "maya", credentialId: "bWF5YQ" }
  const bob = { tag: "bob", credentialId: "Ym9i" }
  const { native, phone } = fakeNative(
    null,
    '{"ok":true,"value":{"address":"0x1"}}',
    JSON.stringify([maya]),
  )
  const client = createEngineClient(native)
  let heard = 0
  client.subscribe(() => heard++)
  const first = client.getRemembered()
  assert.deepEqual(first, [maya])
  // The native module rewrites them as a sign-in ends: here, another account, first.
  await client.signInWithPasskey()
  assert.equal(client.getRemembered(), first)
  assert.equal(heard, 0)
  phone.remembered = JSON.stringify([{ ...bob, registering: true }, maya])
  await client.request("signIn", {
    credentialId: "Ym9i",
    authenticatorData: "",
    clientDataJSON: "",
    signature: "",
  })
  assert.deepEqual(client.getRemembered(), [{ ...bob, registering: true }, maya])
  assert.equal(heard, 1)
  client.rememberRegistered("bob")
  assert.deepEqual(client.getRemembered(), [bob, maya])
  assert.equal(heard, 2)
  client.forgetRemembered(maya.credentialId)
  assert.deepEqual(client.getRemembered(), [bob])
  assert.equal(heard, 3)
  client.forgetRemembered(bob.credentialId)
  assert.deepEqual(client.getRemembered(), [])
})

test("the client takes nothing for a remembered account that is not one", () => {
  const remembered = (json: string) =>
    createEngineClient(fakeNative(null, null, json).native).getRemembered()
  for (const kept of ["not json", "{}", "null", '{"tag":"maya","credentialId":"a"}']) {
    assert.deepEqual(remembered(kept), [])
  }
  assert.deepEqual(
    remembered(
      '[{"tag":"maya"},{"tag":"","credentialId":"a"},null,7,{"tag":"bob","credentialId":"b","registering":"yes"}]',
    ),
    [{ tag: "bob", credentialId: "b" }],
  )
})

test("the passkeys the phone saw on a security key are read from the phone each time", () => {
  const { native, phone } = fakeNative(null, null)
  const client = createEngineClient(native)
  assert.deepEqual(client.securityKeyPasskeys(), [])
  phone.onKey = ["a2V5"]
  assert.deepEqual(client.securityKeyPasskeys(), ["a2V5"])
})

test("the client reads each remembered account's passkeys, without anything that is not one", () => {
  const remembered = (passkeys: unknown) =>
    createEngineClient(
      fakeNative(null, null, JSON.stringify([{ tag: "maya", credentialId: "a", passkeys }])).native,
    ).getRemembered()
  assert.deepEqual(
    remembered([
      { credentialId: "a" },
      { credentialId: "b", backup: true },
      { credentialId: "" },
      7,
    ]),
    [
      {
        tag: "maya",
        credentialId: "a",
        passkeys: [{ credentialId: "a" }, { credentialId: "b", backup: true }],
      },
    ],
  )
  for (const passkeys of [undefined, [], "a", [{ backup: true }]]) {
    assert.deepEqual(remembered(passkeys), [{ tag: "maya", credentialId: "a" }])
  }
  assert.deepEqual(remembered([{ credentialId: "a", backup: "yes" }]), [
    { tag: "maya", credentialId: "a", passkeys: [{ credentialId: "a" }] },
  ])
  assert.deepEqual(
    remembered([
      { credentialId: "a", manager: "1Password" },
      { credentialId: "b", manager: "", securityKey: true },
      { credentialId: "c", manager: 7, securityKey: "yes" },
    ]),
    [
      {
        tag: "maya",
        credentialId: "a",
        passkeys: [
          { credentialId: "a", manager: "1Password" },
          { credentialId: "b", securityKey: true },
          { credentialId: "c" },
        ],
      },
    ],
  )
})
