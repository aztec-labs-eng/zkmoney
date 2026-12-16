import assert from "node:assert/strict"
import { test } from "node:test"
import type { EngineProtection } from "@obsidion/mobile-engine/protocol"
import {
  loggedInWith,
  protectionView,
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
  ]
  for (const [what, protection, passkey] of cases)
    assert.equal(loggedInWith(protection), passkey, what)
})
