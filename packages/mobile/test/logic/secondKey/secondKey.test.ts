import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineSignUp } from "@obsidion/mobile-engine/protocol"
import {
  passkeyPlace,
  readySentence,
  secondKeyOffer,
  secondKeyView,
} from "../../../src/logic/secondKey/secondKey.ts"

const SYNCED = { manager: "Apple Passwords", securityKey: false, deviceBound: false }
const at = (step: EngineSignUp["step"]): EngineSignUp => ({
  step,
  since: 0,
  tag: "ada",
  ...((step === "choosing" || step === "adding") && { passkey: SYNCED, phoneKey: true }),
})
/** The sheet's options when the page offers the phone key and the phone no backup passkey. */
const PHONE = { phoneKey: true, places: [] }
const LOCKED = { code: "WalletEnginePhoneKeyInvalidated" }

test("offers a second key while the page waits for one, and while it makes the phone key", () => {
  assert.deepEqual(secondKeyView(at("choosing"), undefined, undefined), {
    kind: "choosing",
    adding: false,
    ...PHONE,
    passkey: SYNCED,
  })
  assert.deepEqual(secondKeyView(at("adding"), undefined, undefined), {
    kind: "choosing",
    adding: true,
    ...PHONE,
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
    ...PHONE,
    passkey: SYNCED,
    failure: LOCKED,
  })
  assert.deepEqual(secondKeyView(at("adding"), undefined, LOCKED), {
    kind: "choosing",
    adding: true,
    ...PHONE,
    passkey: SYNCED,
  })
})

test("makes the picked phone key until the account opens, then keeps the ready card until Done", () => {
  const making = { passkey: SYNCED, added: false }
  const added = { passkey: SYNCED, added: true }
  const adding = { kind: "choosing", adding: true, ...PHONE, passkey: SYNCED }
  for (const signUp of [at("choosing"), at("adding"), at("opening"), at("claiming"), undefined])
    assert.deepEqual(secondKeyView(signUp, making, LOCKED), adding)
  // A sign-up that ended without its account, failed or lost, shows no ready card.
  for (const signUp of [at("choosing"), at("adding"), at("opening"), undefined])
    assert.deepEqual(secondKeyView(signUp, added, undefined), adding)
  const ready = { kind: "added", passkey: SYNCED }
  assert.deepEqual(secondKeyView(at("claiming"), added, undefined), ready)
  // A paylink's golden ticket proves inside the claim, with the account already open.
  assert.deepEqual(secondKeyView(at("proving"), added, undefined), ready)
  assert.deepEqual(secondKeyView(undefined, added, undefined, true), ready)
})

test("creates the picked backup passkey until the account opens, then rates it on the ready card", () => {
  const KEY = { manager: "YubiKey 5 NFC", securityKey: true, deviceBound: true }
  const both = ["securityKey", "manager"] as const
  const making = { passkey: SYNCED, where: "securityKey" as const, added: false }
  // The page offers no phone key here, as on a phone that can't read the new account's slot.
  const { phoneKey: _offered, ...noPhoneKey } = at("adding")
  assert.deepEqual(secondKeyView(noPhoneKey, making, undefined, false, both), {
    kind: "choosing",
    adding: true,
    phoneKey: false,
    places: both,
    where: "securityKey",
    passkey: SYNCED,
  })
  const added = { ...making, added: true, backup: KEY }
  assert.deepEqual(secondKeyView(undefined, added, undefined, true, both), {
    kind: "added",
    passkey: SYNCED,
    backup: KEY,
  })
})

test("offers the second keys the phone can add, and none when it can add neither", () => {
  assert.deepEqual(secondKeyOffer(true, ["manager"]), {
    secondKey: { phoneKey: true, backupPasskey: true },
  })
  assert.deepEqual(secondKeyOffer(false, ["securityKey"]), { secondKey: { backupPasskey: true } })
  assert.deepEqual(secondKeyOffer(true, []), { secondKey: { phoneKey: true } })
  assert.equal(secondKeyOffer(false, []), null)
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
