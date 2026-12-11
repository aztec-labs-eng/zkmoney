import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineSignUp } from "@obsidion/mobile-engine/protocol"
import {
  passkeyPlace,
  readySentence,
  secondKeyView,
} from "../../../src/logic/secondKey/secondKey.ts"

const SYNCED = { manager: "Apple Passwords", securityKey: false, deviceBound: false }
const at = (step: EngineSignUp["step"]): EngineSignUp => ({
  step,
  since: 0,
  tag: "ada",
  ...((step === "choosing" || step === "adding") && { passkey: SYNCED }),
})
const LOCKED = { code: "WalletEnginePhoneKeyInvalidated" }

test("offers a second key while the page waits for one, and while it makes the phone key", () => {
  assert.deepEqual(secondKeyView(at("choosing"), undefined, undefined), {
    kind: "choosing",
    adding: false,
    passkey: SYNCED,
  })
  assert.deepEqual(secondKeyView(at("adding"), undefined, undefined), {
    kind: "choosing",
    adding: true,
    passkey: SYNCED,
  })
})

test("shows no sheet before the passkey exists, or once the person went on without a second key", () => {
  for (const step of ["waiting", "drawing", "creating", "opening", "claiming"] as const)
    assert.equal(secondKeyView(at(step), undefined, undefined), undefined, step)
  assert.equal(secondKeyView(undefined, undefined, undefined), undefined)
})

test("says why the last phone key didn't go on, until the next one is being made", () => {
  assert.deepEqual(secondKeyView(at("choosing"), undefined, LOCKED), {
    kind: "choosing",
    adding: false,
    passkey: SYNCED,
    failure: LOCKED,
  })
  assert.deepEqual(secondKeyView(at("adding"), undefined, LOCKED), {
    kind: "choosing",
    adding: true,
    passkey: SYNCED,
  })
})

test("makes the picked phone key until the account opens, then keeps the ready card until Done", () => {
  const making = { passkey: SYNCED, added: false }
  const added = { passkey: SYNCED, added: true }
  const adding = { kind: "choosing", adding: true, passkey: SYNCED }
  for (const signUp of [at("choosing"), at("adding"), at("opening"), at("claiming"), undefined])
    assert.deepEqual(secondKeyView(signUp, making, LOCKED), adding)
  // A sign-up that ended without its account, failed or lost, shows no ready card.
  for (const signUp of [at("choosing"), at("adding"), at("opening"), undefined])
    assert.deepEqual(secondKeyView(signUp, added, undefined), adding)
  const ready = { kind: "added", passkey: SYNCED }
  assert.deepEqual(secondKeyView(at("claiming"), added, undefined), ready)
  assert.deepEqual(secondKeyView(undefined, added, undefined, true), ready)
})

const PLACES = {
  securityKey: "Security key",
  thisDevice: "This device only",
  manager: "{manager} · Syncs",
  synced: "Syncs to your devices",
}

test("names the manager that syncs the passkey, and says where one that doesn't sync lives", () => {
  assert.equal(passkeyPlace(SYNCED, PLACES), "Apple Passwords · Syncs")
  assert.equal(passkeyPlace({ securityKey: false, deviceBound: false }, PLACES), PLACES.synced)
  assert.equal(passkeyPlace(undefined, PLACES), PLACES.synced)
  assert.equal(passkeyPlace({ securityKey: false, deviceBound: true }, PLACES), PLACES.thisDevice)
  assert.equal(
    passkeyPlace({ manager: "YubiKey 5 NFC", securityKey: true, deviceBound: true }, PLACES),
    PLACES.securityKey,
  )
})

const READY = { named: "{manager} keeps it", unnamed: "It syncs", unsynced: "It stays put" }

test("says what still opens the account by where the passkey lives", () => {
  assert.equal(readySentence(SYNCED, READY), "Apple Passwords keeps it")
  assert.equal(readySentence({ securityKey: false, deviceBound: false }, READY), READY.unnamed)
  assert.equal(readySentence({ securityKey: true, deviceBound: true }, READY), READY.unsynced)
  assert.equal(readySentence({ securityKey: false, deviceBound: true }, READY), READY.unsynced)
})
