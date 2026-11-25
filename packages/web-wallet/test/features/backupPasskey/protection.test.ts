// @vitest-environment node
/** Settings' Passkeys row and the Account protection card read the account's protection here. */
import { providerNameFor } from "@obsidion/passkey-web"
import type { QueryState } from "@obsidion/front-core"
import type { AccountKeys } from "@obsidion/wallet-features/flows/backupPasskey/accountKeys"
import { describe, expect, it } from "vitest"
import {
  selectProtection,
  selectSecondKey,
  type Protection,
} from "../../../src/features/backupPasskey/protection"
import type { BackupRecord } from "../../../src/platform/auth/WebPasskeyIdentityMap"

const SYNCED_AAGUID = "53414d53-554e-4700-0000-000000000000"
const manager = providerNameFor(SYNCED_AAGUID)
const backup = { account: "0xowner", envelope: "0x01" }
const synced: BackupRecord = { backupEligible: true, prfAaguid: SYNCED_AAGUID }
const securityKey: BackupRecord = { backupEligible: false, securityKey: true }

describe("selectProtection", () => {
  it.each<
    [
      string,
      BackupRecord | undefined,
      { passkeys?: number; secondKey: boolean | undefined },
      Protection | undefined,
    ]
  >([
    ["no record and no chain count", undefined, { secondKey: true }, undefined],
    ["no record and one key on the chain", undefined, { passkeys: 1, secondKey: false }, undefined],
    [
      "no record and two keys on the chain",
      undefined,
      { passkeys: 2, secondKey: false },
      { level: "excellent", passkeys: 2, securityKey: false, row: "level" },
    ],
    [
      "a synced passkey whose manager the browser recorded",
      synced,
      { secondKey: false },
      { level: "good", passkeys: 1, securityKey: false, row: "manager", manager: manager! },
    ],
    [
      "a synced passkey with no recorded manager",
      { backupEligible: true },
      { secondKey: false },
      { level: "good", passkeys: 1, securityKey: false, row: "level" },
    ],
    [
      "a passkey on a security key",
      securityKey,
      { secondKey: false },
      { level: "poor", passkeys: 1, securityKey: true, row: "level" },
    ],
    [
      "a synced passkey before the chain tells",
      synced,
      { secondKey: undefined },
      undefined,
    ],
    [
      "a synced passkey once the chain lists a second key",
      synced,
      { secondKey: true },
      { level: "excellent", passkeys: 2, securityKey: false, row: "level", manager: manager! },
    ],
    [
      "a passkey set of three once the chain lists a second key",
      { backupEligible: false, passkeySet: ["ab", "cd", "ef"] },
      { secondKey: true },
      { level: "excellent", passkeys: 3, securityKey: false, row: "level" },
    ],
    [
      "the chain's count over the record's",
      { ...synced, backup },
      { passkeys: 1, secondKey: true },
      { level: "good", passkeys: 1, securityKey: false, row: "manager", manager: manager! },
    ],
  ])("%s", (_, record, chain, protection) => {
    expect(selectProtection(record, chain)).toEqual(protection)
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
    ["an account the chain does not register", { status: "ready", value: "unverified", refreshing: false }, false],
    ["two keys on the chain", { status: "ready", value: keys(2), refreshing: false }, true],
    ["the last read's two keys while it reads again", { status: "ready", value: keys(2), refreshing: true }, true],
  ])("%s", (_, state, secondKey) => {
    expect(selectSecondKey(state)).toBe(secondKey)
  })
})
