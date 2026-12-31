import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineProtection } from "@obsidion/mobile-engine/protocol"
import {
  listedKeys,
  loggedInWith,
  protectionView,
  withRemembered,
  type ProtectionCopy,
  type Rating,
} from "../../../src/logic/protection/protection.ts"

/** The web's rating, which names what it was asked. */
const WEB: Rating = {
  level: ({ passkeys, deviceBound }) =>
    passkeys > 1 ? "excellent" : deviceBound ? "poor" : "good",
  sentence: ({ level, passkeys, securityKey, manager }) =>
    `web ${level} ${passkeys}${securityKey ? " key" : ""}${manager ? ` ${manager}` : ""}`,
}
const COPY: ProtectionCopy = {
  poorPhone: "only on this phone",
  twoKeys: "both keys work here",
  passkeyOnly: "only your passkey here",
}
const SYNCED = { manager: "Apple Passwords", securityKey: false, deviceBound: false }

test("rates the account by its keys, in the web's words for one key and the app's for two", () => {
  const cases: [string, EngineProtection, ReturnType<typeof protectionView>][] = [
    [
      "a synced passkey",
      { passkey: SYNCED },
      { level: "good", sentence: "web good 1 Apple Passwords" },
    ],
    [
      "a passkey on this phone alone",
      { passkey: { securityKey: false, deviceBound: true } },
      { level: "poor", sentence: "only on this phone" },
    ],
    [
      "a passkey on a security key",
      { passkey: { securityKey: true, deviceBound: true } },
      { level: "poor", sentence: "web poor 1 key" },
    ],
    [
      "this phone's phone key",
      { passkey: SYNCED, second: "phoneKey" },
      { level: "excellent", sentence: "both keys work here" },
    ],
    [
      "this phone's phone key, stopped, as the passkey alone",
      { passkey: SYNCED, second: "stopped" },
      { level: "good", sentence: "web good 1 Apple Passwords" },
    ],
    [
      "this phone's phone key, stopped, beside a passkey on this phone alone",
      { passkey: { securityKey: false, deviceBound: true }, second: "stopped" },
      { level: "poor", sentence: "only on this phone" },
    ],
    [
      "another phone's phone key",
      { passkey: SYNCED, second: "otherPhone" },
      { level: "excellent", sentence: "only your passkey here" },
    ],
    [
      "a second passkey",
      { passkey: SYNCED, second: "passkey" },
      { level: "excellent", sentence: "both keys work here" },
    ],
    [
      "a second key the chain didn't name",
      { passkey: SYNCED, second: "unread" },
      { level: "excellent", sentence: "both keys work here" },
    ],
    ["a passkey no page rated, as a synced one", {}, { level: "good", sentence: "web good 1" }],
  ]
  for (const [what, protection, shown] of cases)
    assert.deepEqual(protectionView(protection, WEB, COPY), shown, what)
})

test("names the passkey that logged in only when the account has two passkeys", () => {
  const cases: [string, EngineProtection, ReturnType<typeof loggedInWith>][] = [
    ["the first passkey, beside a backup", { passkey: SYNCED, second: "passkey" }, "signUp"],
    [
      "the backup, beside the first",
      { passkey: SYNCED, backup: true, second: "passkey" },
      "backup",
    ],
    ["one passkey", { passkey: SYNCED }, undefined],
    ["a passkey beside this phone's phone key", { passkey: SYNCED, second: "phoneKey" }, undefined],
    [
      "a passkey beside another phone's phone key",
      { passkey: SYNCED, second: "otherPhone" },
      undefined,
    ],
    [
      "a passkey beside a key the chain didn't name",
      { passkey: SYNCED, second: "unread" },
      undefined,
    ],
    [
      "a second passkey, while a phone key beside both logged in",
      { passkey: SYNCED, byPhoneKey: true, second: "passkey" },
      undefined,
    ],
  ]
  for (const [what, protection, passkey] of cases)
    assert.equal(loggedInWith(protection), passkey, what)
})

test("lists the keys in one order, marking the one that logged in", () => {
  const cases: [string, EngineProtection, ReturnType<typeof listedKeys>][] = [
    ["one passkey, unmarked", { passkey: SYNCED }, [{ key: "remembered", loggedIn: false }]],
    [
      "the first passkey, then the backup",
      { passkey: SYNCED, second: "passkey" },
      [
        { key: "remembered", loggedIn: true },
        { key: "passkey", loggedIn: false },
      ],
    ],
    [
      "the first passkey, then the backup that logged in",
      { passkey: SYNCED, backup: true, second: "passkey" },
      [
        { key: "passkey", loggedIn: false },
        { key: "remembered", loggedIn: true },
      ],
    ],
    [
      "the passkey that logged in, then this phone's phone key",
      { passkey: SYNCED, second: "phoneKey" },
      [
        { key: "remembered", loggedIn: true },
        { key: "phoneKey", loggedIn: false },
      ],
    ],
    [
      "the passkey that logged in, then a phone key that stopped",
      { passkey: SYNCED, second: "stopped" },
      [
        { key: "remembered", loggedIn: true },
        { key: "stopped", loggedIn: false },
      ],
    ],
    [
      "the passkey that logged in, then another phone's phone key",
      { passkey: SYNCED, second: "otherPhone" },
      [
        { key: "remembered", loggedIn: true },
        { key: "otherPhone", loggedIn: false },
      ],
    ],
    [
      "a key the chain didn't name",
      { passkey: SYNCED, second: "unread" },
      [
        { key: "remembered", loggedIn: true },
        { key: "unread", loggedIn: false },
      ],
    ],
    [
      "this phone's phone key, which logged in",
      { passkey: SYNCED, byPhoneKey: true, second: "phoneKey" },
      [
        { key: "remembered", loggedIn: false },
        { key: "phoneKey", loggedIn: true },
      ],
    ],
    [
      "a phone key that logged in, then stopped",
      { passkey: SYNCED, byPhoneKey: true, second: "stopped" },
      [
        { key: "remembered", loggedIn: false },
        { key: "stopped", loggedIn: true },
      ],
    ],
    [
      "a phone key that logged in, which the chain didn't name since",
      { passkey: SYNCED, byPhoneKey: true, second: "unread" },
      [
        { key: "remembered", loggedIn: false },
        { key: "unread", loggedIn: true },
      ],
    ],
    [
      "a phone key that logged in, after the backup the phone remembers",
      { passkey: SYNCED, backup: true, byPhoneKey: true, second: "phoneKey" },
      [
        { key: "remembered", loggedIn: false },
        { key: "phoneKey", loggedIn: true },
      ],
    ],
    [
      "two passkeys, while the phone key that logged in didn't read",
      { passkey: SYNCED, byPhoneKey: true, second: "passkey" },
      [
        { key: "remembered", loggedIn: false },
        { key: "passkey", loggedIn: false },
      ],
    ],
  ]
  for (const [what, protection, keys] of cases) assert.deepEqual(listedKeys(protection), keys, what)
})

test("names the passkey's manager as the phone remembers it, whichever key logged in", () => {
  const synced = { securityKey: false, deviceBound: false }
  const google = { credentialId: "c2lnbnVw", manager: "Google Password Manager" }
  const named = { ...synced, manager: google.manager }
  const backup = { credentialId: "YmFja3Vw", backup: true as const, manager: "1Password" }
  const account = { credentialId: google.credentialId, passkeys: [google, backup] }
  const cases: [
    string,
    EngineProtection,
    Parameters<typeof withRemembered>[1],
    string[],
    object,
  ][] = [
    [
      "a passkey's log-in, whose answer names none",
      { passkey: synced, second: "phoneKey" },
      account,
      [],
      { passkey: named, second: "phoneKey" },
    ],
    [
      "a phone key's log-in, which rates no passkey",
      { byPhoneKey: true, second: "phoneKey" },
      account,
      [],
      { passkey: named, byPhoneKey: true, second: "phoneKey" },
    ],
    [
      "a backup's log-in, by the backup's own manager",
      { passkey: synced, backup: true, second: "passkey" },
      { ...account, credentialId: backup.credentialId },
      [],
      { passkey: { ...synced, manager: "1Password" }, backup: true, second: "passkey" },
    ],
    [
      "a sign-up, whose creation named its own",
      { passkey: SYNCED },
      account,
      [],
      { passkey: SYNCED },
    ],
    [
      "a phone key's log-in beside a passkey its record marks as a security key",
      { byPhoneKey: true, second: "phoneKey" },
      { credentialId: "key", passkeys: [{ credentialId: "key", securityKey: true }] },
      [],
      {
        passkey: { securityKey: true, deviceBound: true },
        byPhoneKey: true,
        second: "phoneKey",
      },
    ],
    [
      "a phone key's log-in beside a passkey the phone saw on a security key",
      { byPhoneKey: true, second: "phoneKey" },
      { credentialId: "key" },
      ["key"],
      {
        passkey: { securityKey: true, deviceBound: true },
        byPhoneKey: true,
        second: "phoneKey",
      },
    ],
    [
      "a passkey no manager was named for",
      { passkey: synced },
      { credentialId: "other", passkeys: [google] },
      [],
      { passkey: synced },
    ],
    [
      "an account the phone doesn't remember",
      { passkey: synced },
      undefined,
      [],
      { passkey: synced },
    ],
  ]
  for (const [what, protection, remembered, onSecurityKey, shown] of cases)
    assert.deepEqual(withRemembered(protection, remembered, onSecurityKey), shown, what)
})
