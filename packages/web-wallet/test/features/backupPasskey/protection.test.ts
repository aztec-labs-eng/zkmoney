// @vitest-environment node
/** Settings' Passkeys row and the Account protection card read the account's protection here. */
import { providerNameFor } from "@obsidion/passkey-web"
import { describe, expect, it } from "vitest"
import { selectProtection, type Protection } from "../../../src/features/backupPasskey/protection"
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
      { passkeys?: number; secondKey: boolean },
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
