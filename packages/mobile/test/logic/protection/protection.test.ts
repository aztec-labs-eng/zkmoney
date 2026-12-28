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
  ready: {
    named: "this phone and {manager}",
    unnamed: "this phone and a manager",
    unsynced: "two",
  },
  passkeyOnly: "only your passkey here",
}
const SYNCED = { manager: "Apple Passwords", securityKey: false, deviceBound: false }

test("rates the account by its keys, in the web's words except where the phone key decides", () => {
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
      { level: "excellent", sentence: "this phone and Apple Passwords" },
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
      { level: "excellent", sentence: "web excellent 2 Apple Passwords" },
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

test("lists the keys in one order, marking the key that logged in and the phone key that pays", () => {
  const cases: [string, EngineProtection, ReturnType<typeof listedKeys>][] = [
    ["one passkey, unmarked", { passkey: SYNCED }, [{ key: "remembered", badges: [] }]],
    [
      "the first passkey, then the backup",
      { passkey: SYNCED, second: "passkey" },
      [
        { key: "remembered", badges: ["loggedIn"] },
        { key: "passkey", badges: [] },
      ],
    ],
    [
      "the first passkey, then the backup that logged in",
      { passkey: SYNCED, backup: true, second: "passkey" },
      [
        { key: "passkey", badges: [] },
        { key: "remembered", badges: ["loggedIn"] },
      ],
    ],
    [
      "this phone's phone key, which approves payments",
      { passkey: SYNCED, second: "phoneKey" },
      [
        { key: "remembered", badges: ["loggedIn"] },
        { key: "phoneKey", badges: ["approvesPayments"] },
      ],
    ],
    [
      "a phone key that stopped, which approves nothing",
      { passkey: SYNCED, second: "stopped" },
      [
        { key: "remembered", badges: ["loggedIn"] },
        { key: "stopped", badges: [] },
      ],
    ],
    [
      "another phone's phone key, which approves nothing here",
      { passkey: SYNCED, second: "otherPhone" },
      [
        { key: "remembered", badges: ["loggedIn"] },
        { key: "otherPhone", badges: [] },
      ],
    ],
    [
      "a key the chain didn't name",
      { passkey: SYNCED, second: "unread" },
      [
        { key: "remembered", badges: ["loggedIn"] },
        { key: "unread", badges: [] },
      ],
    ],
    [
      "this phone's phone key, which logged in and approves payments",
      { passkey: SYNCED, byPhoneKey: true, second: "phoneKey" },
      [
        { key: "remembered", badges: [] },
        { key: "phoneKey", badges: ["loggedIn", "approvesPayments"] },
      ],
    ],
    [
      "a phone key that logged in, then stopped",
      { passkey: SYNCED, byPhoneKey: true, second: "stopped" },
      [
        { key: "remembered", badges: [] },
        { key: "stopped", badges: ["loggedIn"] },
      ],
    ],
    [
      "a phone key that logged in, which the chain didn't name since",
      { passkey: SYNCED, byPhoneKey: true, second: "unread" },
      [
        { key: "remembered", badges: [] },
        { key: "unread", badges: ["loggedIn"] },
      ],
    ],
    [
      "a phone key that logged in, after the backup the phone remembers",
      { passkey: SYNCED, backup: true, byPhoneKey: true, second: "phoneKey" },
      [
        { key: "remembered", badges: [] },
        { key: "phoneKey", badges: ["loggedIn", "approvesPayments"] },
      ],
    ],
    [
      "two passkeys, while the phone key that logged in didn't read",
      { passkey: SYNCED, byPhoneKey: true, second: "passkey" },
      [
        { key: "remembered", badges: [] },
        { key: "passkey", badges: [] },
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
