import assert from "node:assert/strict"
import { test } from "node:test"
import {
  choicesFor,
  isPhoneKey,
  leadOf,
  passkeyChoices,
} from "../../../src/logic/passkeyChoice/passkeyChoice.ts"

const signUp = { credentialId: "c2lnbnVw" }
const backup = { credentialId: "YmFja3Vw", backup: true as const }

test("an account with one passkey offers no choice, so Log in asks for it at once", () => {
  assert.equal(passkeyChoices({ credentialId: signUp.credentialId }, []), undefined)
  assert.equal(
    passkeyChoices({ credentialId: signUp.credentialId, passkeys: [signUp] }, []),
    undefined,
  )
})

test("an account with one passkey and a phone key on this phone offers both, the phone key last", () => {
  const account = { credentialId: signUp.credentialId, passkeys: [signUp] }
  assert.deepEqual(passkeyChoices(account, [], "faceID"), [
    { credentialId: signUp.credentialId, role: "signUp" },
    { credentialId: signUp.credentialId, phoneKey: "faceID" },
  ])
  // One the page has not named passkeys for yet still offers its phone key.
  assert.deepEqual(passkeyChoices({ credentialId: signUp.credentialId }, [], "biometrics"), [
    { credentialId: signUp.credentialId, role: "unknown" },
    { credentialId: signUp.credentialId, phoneKey: "biometrics" },
  ])
})

test("an account with several passkeys lists its phone key after them", () => {
  const account = { credentialId: backup.credentialId, passkeys: [signUp, backup] }
  const choices = passkeyChoices(account, [], "touchID")
  assert.deepEqual(choices, [
    { credentialId: backup.credentialId, role: "backup", lastUsed: true },
    { credentialId: signUp.credentialId, role: "signUp" },
    { credentialId: backup.credentialId, phoneKey: "touchID" },
  ])
  assert.deepEqual(choices?.map(isPhoneKey), [false, false, true])
})

test("Log in offers each passkey by its role, the last used first and marked", () => {
  const account = { credentialId: backup.credentialId, passkeys: [signUp, backup] }
  assert.deepEqual(passkeyChoices(account, []), [
    { credentialId: backup.credentialId, role: "backup", lastUsed: true },
    { credentialId: signUp.credentialId, role: "signUp" },
  ])
})

test("a passkey the phone saw on a security key says so", () => {
  const account = { credentialId: signUp.credentialId, passkeys: [signUp, backup] }
  assert.deepEqual(passkeyChoices(account, [backup.credentialId]), [
    { credentialId: signUp.credentialId, role: "signUp", lastUsed: true },
    { credentialId: backup.credentialId, role: "backup", securityKey: true },
  ])
})

test("a passkey the account's record marks as a security key says so", () => {
  const account = {
    credentialId: signUp.credentialId,
    passkeys: [signUp, { ...backup, securityKey: true as const }],
  }
  assert.deepEqual(passkeyChoices(account, [])?.[1], {
    credentialId: backup.credentialId,
    role: "backup",
    securityKey: true,
  })
})

test("a passkey names the manager the page named for it", () => {
  const account = {
    credentialId: signUp.credentialId,
    passkeys: [{ ...signUp, manager: "1Password" }, backup],
  }
  assert.deepEqual(passkeyChoices(account, [backup.credentialId]), [
    { credentialId: signUp.credentialId, role: "signUp", manager: "1Password", lastUsed: true },
    { credentialId: backup.credentialId, role: "backup", securityKey: true },
  ])
})

test("several backups are numbered in the order Ethereum lists them", () => {
  const second = { credentialId: "c2Vjb25k", backup: true as const }
  const account = { credentialId: second.credentialId, passkeys: [signUp, backup, second] }
  assert.deepEqual(
    passkeyChoices(account, [])?.map(({ role, number }) => [role, number]),
    [
      ["backup", 2],
      ["signUp", undefined],
      ["backup", 1],
    ],
  )
})

test("a last used passkey the page did not name has no role", () => {
  const account = { credentialId: "bmV3", passkeys: [signUp, backup] }
  assert.deepEqual(passkeyChoices(account, [])?.[0], {
    credentialId: "bmV3",
    role: "unknown",
    lastUsed: true,
  })
})

test("a Log in that names an account lists only that account's passkeys", () => {
  const choices = passkeyChoices(
    { credentialId: signUp.credentialId, passkeys: [signUp, backup] },
    [],
  )
  assert.ok(choices)
  const choosing = { tag: "other", choices }
  assert.equal(choicesFor(choosing, "other"), choices)
  assert.equal(choicesFor(choosing, "last"), undefined)
  assert.equal(choicesFor(choosing, undefined), undefined)
  assert.equal(choicesFor(undefined, "last"), undefined)
})

test("Log in's lead says either passkey, either key beside a phone key, or any of more", () => {
  const two = [signUp, backup]
  const listed = { credentialId: signUp.credentialId, passkeys: two }
  assert.equal(leadOf(passkeyChoices(listed, []) ?? []), "two")
  assert.equal(
    leadOf(passkeyChoices({ ...listed, passkeys: [signUp] }, [], "faceID") ?? []),
    "twoKeys",
  )
  assert.equal(leadOf(passkeyChoices(listed, [], "faceID") ?? []), "more")
})
