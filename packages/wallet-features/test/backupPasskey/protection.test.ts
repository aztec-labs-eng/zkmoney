// @vitest-environment node
/** Settings' Passkeys row and the Account protection card read the account's protection here. */
import type { QueryState } from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import {
  recordProtection,
  selectProtection,
  selectSecondKey,
  type Protection,
  type ProtectionRecord,
} from "../../src/backupPasskey/protection"
import { protectionLevel, type ProtectionLevel } from "../../src/identity/protectionLevel"
import type { AccountKeys } from "../../src/flows/backupPasskey/accountKeys"

const backup = { account: "0xowner", envelope: "0x01" }

describe("protectionLevel", () => {
  it.each<[number, boolean, ProtectionLevel]>([
    [1, true, "poor"],
    [1, false, "good"],
    [2, true, "excellent"],
    [2, false, "excellent"],
    [3, false, "excellent"],
  ])("%i passkey(s), device-bound %s: %s", (passkeys, deviceBound, level) => {
    expect(protectionLevel({ passkeys, deviceBound })).toBe(level)
  })
})

describe("recordProtection", () => {
  it.each<[string, ProtectionRecord, number, boolean | undefined]>([
    ["a passkey on one device", { backupEligible: false }, 1, true],
    ["a synced passkey", { backupEligible: true }, 1, false],
    ["a synced security key by its flag", { backupEligible: true, securityKey: true }, 1, false],
    ["a record without the flag, by the security-key verdict", { securityKey: true }, 1, true],
    ["a record without the flag or the verdict", {}, 1, undefined],
    [
      "a one-device passkey whose set is one key",
      { backupEligible: false, passkeySet: ["ab"] },
      1,
      true,
    ],
    ["a passkey set of two", { backupEligible: false, passkeySet: ["ab", "cd"] }, 2, true],
    ["a backup this browser wrote", { backupEligible: true, backup }, 2, false],
  ])("%s", (_, record, passkeys, deviceBound) => {
    expect(recordProtection(record)).toEqual({ passkeys, deviceBound })
  })
})

/** The manager's name the view passes in for the synced passkey's record. */
const manager = "Samsung Pass"
const synced: ProtectionRecord = { backupEligible: true }
const securityKey: ProtectionRecord = { backupEligible: false, securityKey: true }

describe("selectProtection", () => {
  it.each<
    [
      string,
      ProtectionRecord | undefined,
      { passkeys?: number; secondKey: boolean | undefined },
      string | undefined,
      Protection | undefined,
    ]
  >([
    ["no record and no chain count", undefined, { secondKey: true }, undefined, undefined],
    [
      "no record and one key on the chain",
      undefined,
      { passkeys: 1, secondKey: false },
      undefined,
      undefined,
    ],
    [
      "no record and two keys on the chain",
      undefined,
      { passkeys: 2, secondKey: false },
      undefined,
      { level: "excellent", passkeys: 2, securityKey: false, row: "level" },
    ],
    [
      "a synced passkey whose manager the browser recorded",
      synced,
      { secondKey: false },
      manager,
      { level: "good", passkeys: 1, securityKey: false, row: "manager", manager },
    ],
    [
      "a synced passkey with no recorded manager",
      { backupEligible: true },
      { secondKey: false },
      undefined,
      { level: "good", passkeys: 1, securityKey: false, row: "level" },
    ],
    [
      "a passkey on a security key",
      securityKey,
      { secondKey: false },
      undefined,
      { level: "poor", passkeys: 1, securityKey: true, row: "level" },
    ],
    [
      "a synced passkey before the chain tells",
      synced,
      { secondKey: undefined },
      manager,
      undefined,
    ],
    [
      "a synced passkey once the chain lists a second key",
      synced,
      { secondKey: true },
      manager,
      { level: "excellent", passkeys: 2, securityKey: false, row: "level", manager },
    ],
    [
      "a passkey set of three once the chain lists a second key",
      { backupEligible: false, passkeySet: ["ab", "cd", "ef"] },
      { secondKey: true },
      undefined,
      { level: "excellent", passkeys: 3, securityKey: false, row: "level" },
    ],
    [
      "the chain's count over the record's",
      { ...synced, backup },
      { passkeys: 1, secondKey: true },
      manager,
      { level: "good", passkeys: 1, securityKey: false, row: "manager", manager },
    ],
  ])("%s", (_, record, chain, named, protection) => {
    expect(selectProtection(record, chain, named)).toEqual(protection)
  })
})

const keys = (authKeyCount: number): AccountKeys => ({
  rows: [],
  authKeyCount,
  owner: "0x00000000000000000000000000000000000000aa",
  session: "ab",
})

describe("selectSecondKey", () => {
  it.each<[string, QueryState<AccountKeys | "unverified">, boolean | undefined]>([
    ["a read with no value yet", { status: "pending", refreshing: true }, undefined],
    ["a failed read", { status: "failed", error: new Error("rpc"), refreshing: false }, undefined],
    [
      "a kept value whose re-read failed",
      { status: "ready", value: keys(2), error: new Error("rpc"), refreshing: false },
      undefined,
    ],
    ["one key on the chain", { status: "ready", value: keys(1), refreshing: false }, false],
    [
      "an account the chain does not register",
      { status: "ready", value: "unverified", refreshing: false },
      false,
    ],
    ["two keys on the chain", { status: "ready", value: keys(2), refreshing: false }, true],
    [
      "the last read's two keys while it reads again",
      { status: "ready", value: keys(2), refreshing: true },
      true,
    ],
  ])("%s", (_, state, secondKey) => {
    expect(selectSecondKey(state)).toBe(secondKey)
  })
})
