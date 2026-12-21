import assert from "node:assert/strict"
import { test } from "node:test"
import type { WalletAccount, WalletState } from "../../../src/logic/engineClient/engineClient.ts"
import {
  accountPasskeys,
  afterPost,
  afterSignIn,
  asked,
  asking,
  IDLE,
  keptDue,
  NO_LOSSES,
  OPENING_MS,
  phoneKeyGone,
  phoneKeyOf,
  type PhoneKeys,
  registeredTag,
  rememberedTag,
  rememberedWith,
  settle,
  stoppedAsking,
  unlocked,
} from "../../../src/logic/signIn/signIn.ts"

const REFUSED = { code: "account.unlockFailed", refusal: { name: "NoWallet", message: "No." } }

test("a sign-in that found the account leaves no message", () => {
  assert.deepEqual(afterSignIn({ ok: true, value: { address: "0x1" } }), IDLE)
})

test("a closed passkey sheet says so, for a screen that answers it", () => {
  assert.deepEqual(afterSignIn(undefined), { busy: false, closed: true })
})

test("a phone key's log-in asks for the remembered account's key, and a closed Face ID says nothing", () => {
  const asked = asking(7, "cred", true)
  assert.deepEqual(asked, { busy: true, since: 7, credentialId: "cred", phoneKey: true })
  assert.deepEqual(asking(7, undefined, true), { busy: true, since: 7 })
  assert.deepEqual(settle(asked, asked, undefined), IDLE)
  const failure = { code: "phoneKey.refused" }
  assert.deepEqual(settle(asked, asked, { ok: false, failure }), { busy: false, failure })
})

test("a phone key the page refused, or one that no longer opens, leaves the account to its passkey", () => {
  const ended = (code: string) => phoneKeyGone({ ok: false, failure: { code } })
  assert.equal(ended("phoneKey.refused"), true)
  assert.equal(ended("phoneKey.invalidated"), true)
  assert.equal(ended("phoneKey.missing"), true)
  // A lockout, a network out of reach or a closed check leaves the key to try again.
  assert.equal(ended("phoneKey.unavailable"), false)
  assert.equal(ended("wallet.notReady"), false)
  assert.equal(phoneKeyGone(undefined), false)
  assert.equal(phoneKeyGone({ ok: true, value: { address: "0x1" } }), false)
})

test("Log in offers a phone key the phone listed as ready, by how the phone checks its owner", () => {
  const keys: PhoneKeys = {
    method: { kind: "faceID", ready: true },
    unlockOn: true,
    ready: ["a", "c"],
    gone: [],
  }
  const cases: [string, Parameters<typeof phoneKeyOf>, ReturnType<typeof phoneKeyOf>][] = [
    ["a ready key", [{ credentialId: "a" }, keys, false], "faceID"],
    ["an account whose key the phone didn't list", [{ credentialId: "b" }, keys, false], undefined],
    [
      "a key that opened nothing",
      [{ credentialId: "a" }, { ...keys, gone: ["a"] }, false],
      undefined,
    ],
    [
      "Unlock with Face ID off",
      [{ credentialId: "a" }, { ...keys, unlockOn: false }, false],
      undefined,
    ],
    ["no sensor set up", [{ credentialId: "a" }, { ...keys, method: undefined }, false], undefined],
    [
      "a sensor the app may not use",
      [{ credentialId: "a" }, { ...keys, method: { kind: "touchID", ready: false } }, false],
      undefined,
    ],
    ["the kept account whose Face ID missed", [{ credentialId: "a" }, keys, true], undefined],
    [
      "a fingerprint",
      [{ credentialId: "c" }, { ...keys, method: { kind: "biometrics", ready: true } }, false],
      "biometrics",
    ],
  ]
  for (const [name, args, expected] of cases) assert.equal(phoneKeyOf(...args), expected, name)
})

test("a phone key that opened nothing drops from Log in, and one in a lockout stays", () => {
  const keys: PhoneKeys = {
    method: { kind: "faceID", ready: true },
    unlockOn: true,
    ready: ["a"],
    gone: [],
  }
  const after = (code: string) =>
    phoneKeyOf(
      { credentialId: "a" },
      { ...keys, gone: phoneKeyGone({ ok: false, failure: { code } }) ? ["a"] : [] },
      false,
    )
  assert.equal(after("phoneKey.refused"), undefined)
  assert.equal(after("phoneKey.unavailable"), "faceID")
})

test("a refused sign-in keeps its failure for the screen", () => {
  assert.deepEqual(afterSignIn({ ok: false, failure: REFUSED }), { busy: false, failure: REFUSED })
})

test("a sign-in cancelled at its @tag leaves no message", () => {
  assert.deepEqual(afterSignIn({ ok: false, failure: { code: "aborted" } }), IDLE)
})

test("a reply moves only the sign-in it answers, not one a cancel or a later ask put in its place", () => {
  const first = asking(7, "cred")
  const ok = { ok: true, value: { address: "0x1", tag: "anothertest" } } as const
  assert.deepEqual(settle(first, first, ok), IDLE)
  // The person cancelled at the @tag: the screen is already the way in's.
  assert.deepEqual(settle(IDLE, first, { ok: false, failure: REFUSED }), IDLE)
  const later = asking(9)
  assert.deepEqual(settle(later, first, { ok: false, failure: REFUSED }), later)
  // The auto-answer failed, so the same sign-in waits for a typed tag, as for any passkey.
  assert.deepEqual(settle(asking(7), first, { ok: false, failure: REFUSED }), {
    busy: false,
    failure: REFUSED,
  })
})

test("the app answers the ask for a @tag with a remembered one only for that account's passkey", () => {
  const remembered = [
    { tag: "anothertest", credentialId: "cred" },
    { tag: "leo", credentialId: "leo-cred" },
  ]
  const asks = { step: "needsTag", since: 7 } as const
  assert.equal(rememberedTag(asks, asking(7, "cred"), remembered), "anothertest")
  assert.equal(rememberedTag(asks, asking(7, "leo-cred"), remembered), "leo")
  // Any passkey of the domain may be another account's.
  assert.equal(rememberedTag(asks, asking(7), remembered), undefined)
  assert.equal(rememberedTag(asks, asking(7, "other"), remembered), undefined)
  assert.equal(rememberedTag(asks, asking(7, "cred"), []), undefined)
  // The page refused it, so the person types the tag.
  assert.equal(
    rememberedTag({ ...asks, wrongTag: "anothertest" }, asking(7, "cred"), remembered),
    undefined,
  )
  assert.equal(
    rememberedTag({ step: "opening", since: 7 }, asking(7, "cred"), remembered),
    undefined,
  )
  assert.equal(rememberedTag(asks, IDLE, remembered), undefined)
})

test("the app answers the ask for a @tag for any passkey the remembered account lists", () => {
  const backup = { credentialId: "backup", backup: true } as const
  const remembered = [
    { tag: "maya", credentialId: "signup", passkeys: [{ credentialId: "signup" }, backup] },
  ]
  const asks = { step: "needsTag", since: 7 } as const
  assert.equal(rememberedTag(asks, asking(7, "backup"), remembered), "maya")
})

test("a remembered account offers the passkey that last logged in first, then the others it lists", () => {
  const signup = { credentialId: "signup" }
  const backup = { credentialId: "backup", backup: true } as const
  assert.deepEqual(accountPasskeys({ credentialId: "signup" }), [signup])
  assert.deepEqual(accountPasskeys({ credentialId: "backup", passkeys: [signup, backup] }), [
    backup,
    signup,
  ])
  assert.deepEqual(accountPasskeys({ credentialId: "signup", passkeys: [signup, backup] }), [
    signup,
    backup,
  ])
  // A list read before the last log-in's passkey was added still offers that passkey.
  assert.deepEqual(accountPasskeys({ credentialId: "new", passkeys: [signup] }), [
    { credentialId: "new" },
    signup,
  ])
})

test("a passkey's id finds the remembered account that lists it", () => {
  const maya = {
    tag: "maya",
    credentialId: "signup",
    passkeys: [{ credentialId: "signup" }, { credentialId: "backup", backup: true as const }],
  }
  const leo = { tag: "leo", credentialId: "leo" }
  assert.equal(rememberedWith([leo, maya], "backup"), maya)
  assert.equal(rememberedWith([leo, maya], "signup"), maya)
  assert.equal(rememberedWith([leo, maya], "leo"), leo)
  assert.equal(rememberedWith([leo, maya], "other"), undefined)
  assert.equal(rememberedWith([leo, maya], undefined), undefined)
})

test("the phone hears a new account's @tag registered once the page says so and has read its balance", () => {
  const balance = { total: "0" } as unknown as NonNullable<WalletAccount["balance"]>
  const maya = { address: "0x1", tag: "maya", balance } satisfies WalletAccount
  const remembered = [
    { tag: "maya", credentialId: "maya-cred", registering: true },
    { tag: "leo", credentialId: "leo-cred" },
  ] as const
  assert.equal(registeredTag(maya, remembered), "maya")
  // The page still registers it, or hasn't read it yet: it stays the only account offered.
  assert.equal(registeredTag({ ...maya, registering: true }, remembered), undefined)
  assert.equal(registeredTag({ address: "0x1", tag: "maya" }, remembered), undefined)
  // Its registration stopped, so the @tag never registered: only this phone's data opens it.
  assert.equal(registeredTag({ ...maya, unregistered: true }, remembered), undefined)
  // Nothing to tell: the phone already lists it, or doesn't remember it, or nothing is open.
  assert.equal(registeredTag({ ...maya, tag: "leo" }, remembered), undefined)
  assert.equal(registeredTag({ ...maya, tag: "sam" }, remembered), undefined)
  assert.equal(registeredTag({ address: "0x1", balance }, remembered), undefined)
  assert.equal(registeredTag(undefined, remembered), undefined)
})

test("a sign-in counts as asked from the ask until an account opens or none was asked", () => {
  assert.deepEqual(asking(7), { busy: true, since: 7 })
  assert.deepEqual(asking(7, "cred"), { busy: true, since: 7, credentialId: "cred" })
  assert.equal(asked(asking(7)), true)
  assert.equal(asked(afterSignIn(undefined)), true)
  assert.equal(asked(afterSignIn({ ok: false, failure: REFUSED })), true)
  assert.equal(asked(afterSignIn({ ok: true, value: { address: "0x1" } })), false)
  assert.equal(asked(IDLE), false)
})

test("the kept account opens once the page holds no account and runs no sign-in", () => {
  const ready = { wallet: "ready" } as WalletState
  assert.equal(keptDue("due", ready, IDLE), true)
  // The page has not posted a state yet, or iOS or Android just ended it.
  assert.equal(keptDue("due", undefined, IDLE), false)
  // Its turn has begun, or ended: once per page.
  assert.equal(keptDue("opening", ready, IDLE), false)
  assert.equal(keptDue("over", ready, IDLE), false)
  const signedIn = { ...ready, account: { address: "0x1", tag: "ada" } } as WalletState
  assert.equal(keptDue("due", signedIn, IDLE), false)
  const signingIn = { ...ready, signIn: { step: "finding", since: 1 } } as WalletState
  assert.equal(keptDue("due", signingIn, IDLE), false)
  // A passkey sheet is up.
  assert.equal(keptDue("due", ready, asking(1, "cred")), false)
})

test("two pages lost while the kept account opens stop the app asking Face ID by itself", () => {
  const opening = { wallet: "ready", account: { address: "0x1", tag: "ada" } } as WalletState
  let losses = unlocked(NO_LOSSES, 1_000)
  losses = afterPost(losses, opening, undefined, 11_000)
  assert.equal(stoppedAsking(losses), false)
  // The page that replaced it opens the account again, and dies on the same first sync.
  losses = afterPost(losses, undefined, { wallet: "ready" } as WalletState, 12_000)
  losses = unlocked(losses, 13_000)
  losses = afterPost(losses, opening, undefined, 23_000)
  assert.equal(stoppedAsking(losses), true)
  // A tap tries once more, and the next loss stops it again.
  losses = afterPost(unlocked(losses, 30_000), opening, undefined, 40_000)
  assert.equal(stoppedAsking(losses), true)
})

test("a page lost long after the account opened, or with no unlock, counts for nothing", () => {
  const open = { wallet: "ready", account: { address: "0x1", tag: "ada" } } as WalletState
  const once = afterPost(unlocked(NO_LOSSES, 0), open, undefined, 5_000)
  assert.deepEqual(once, { count: 1 })
  // iOS ended a page that had run past the opening: the count starts again.
  const later = afterPost(unlocked(once, 10_000), open, undefined, 10_000 + OPENING_MS)
  assert.deepEqual(later, NO_LOSSES)
  // A passkey sign-in, not Face ID, opened the account.
  assert.deepEqual(afterPost(NO_LOSSES, open, undefined, 5_000), NO_LOSSES)
  // A post that keeps the page changes nothing.
  const kept = unlocked(NO_LOSSES, 0)
  assert.equal(afterPost(kept, open, { ...open }, 5_000), kept)
  assert.equal(afterPost(kept, undefined, open, 5_000), kept)
})
