// @vitest-environment node
import { PROTON_PASS_AAGUID } from "@obsidion/passkey-web"
import { describe, expect, it } from "vitest"
import { recordProtection } from "../../../src/features/backupPasskey/protection"
import type { BackupRecord } from "../../../src/platform/auth/WebPasskeyIdentityMap"

describe("recordProtection", () => {
  const backup = { account: "0xowner", envelope: "0x01" }
  it.each<[string, BackupRecord, number, boolean]>([
    ["a passkey on one device", { backupEligible: false }, 1, true],
    [
      "a synced passkey, whatever provider made it",
      { backupEligible: true, prfAaguid: PROTON_PASS_AAGUID },
      1,
      false,
    ],
    ["a synced security key by its flag", { backupEligible: true, securityKey: true }, 1, false],
    ["a record without the flag, by the security-key verdict", { securityKey: true }, 1, true],
    ["a record without the flag or the verdict", {}, 1, false],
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
