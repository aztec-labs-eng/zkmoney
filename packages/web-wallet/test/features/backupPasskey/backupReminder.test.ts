// @vitest-environment node
/** Which one-device accounts Home reminds to add a backup passkey. */
import { GPM_AAGUID } from "@obsidion/core/constants"
import { PROTON_PASS_AAGUID } from "@obsidion/passkey-web"
import { describe, expect, it } from "vitest"
import { backupReminderApplies } from "../../../src/features/backupPasskey/backupReminder"
import type { BackupRecord } from "../../../src/platform/auth/WebPasskeyIdentityMap"

const applies = (record: BackupRecord) =>
  backupReminderApplies({
    enabled: true,
    record,
    noAddSaved: true,
    backupOnChain: false,
    dismissed: false,
  })

describe("backupReminderApplies", () => {
  it("reads the authenticator's backup flag where the record keeps it", () => {
    expect(applies({ backupEligible: false })).toBe(true)
    expect(applies({ backupEligible: true, securityKey: true })).toBe(false)
  })

  it("reminds a Proton Pass passkey as a one-device one, by the provider id its creation recorded", () => {
    const proton = { backupEligible: true, prfAaguid: PROTON_PASS_AAGUID }
    expect(applies(proton)).toBe(true)
    expect(applies({ backupEligible: true, prfAaguid: GPM_AAGUID })).toBe(false)
    // An adopted or older record carries no id.
    expect(applies({ backupEligible: true })).toBe(false)
    expect(applies({ ...proton, backup: { account: "0xowner", envelope: "0x01" } })).toBe(false)
    expect(applies({ ...proton, passkeySet: ["ab", "cd"] })).toBe(false)
  })

  it("counts a record without the flag as one device only when it is a security key", () => {
    expect(applies({ securityKey: true })).toBe(true)
    expect(applies({})).toBe(false)
  })

  it("never reminds a two-key account or one with a backup", () => {
    expect(applies({ backupEligible: false, passkeySet: ["ab"] })).toBe(true)
    expect(applies({ backupEligible: false, passkeySet: ["ab", "cd"] })).toBe(false)
    expect(
      applies({ backupEligible: false, backup: { account: "0xowner", envelope: "0x01" } }),
    ).toBe(false)
  })

  it("reminds no one while the build lacks the add, once dismissed, or when a backup or add exists", () => {
    const facts = {
      enabled: true,
      record: { backupEligible: false },
      noAddSaved: true,
      backupOnChain: false,
      dismissed: false,
    }
    expect(backupReminderApplies(facts)).toBe(true)
    for (const over of [
      { enabled: false },
      { dismissed: true },
      { backupOnChain: true },
      { noAddSaved: false },
      { record: undefined },
    ]) {
      expect(backupReminderApplies({ ...facts, ...over })).toBe(false)
    }
  })
})
