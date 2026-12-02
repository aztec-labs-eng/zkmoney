// @vitest-environment node
/** Guards: each failed sheet offers a way on that can work, and a way back. */
import { BackupPasskeyRefusedError, type BackupAddOptions } from "@obsidion/passkey-web"
import { BackupCredentialIdLengthError, BackupSetConflictError } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  backupFailure,
  stateFailure,
  type BackupFailure,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import type { BackupScreen } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import { failedSheet, offersReport } from "@obsidion/wallet-features/backupPasskey/failedSheet"
import { WalletError } from "@obsidion/core/errors"
import {
  sameManagerRefused,
  securityKeyWithoutPrf,
} from "../../../src/platform/auth/backupCreation"
import { signedRecord, BACKUP_PASSKEY } from "../../support/backupAdd"

const closed = () => new DOMException("closed", "NotAllowedError")
const PLACE: BackupAddOptions = {
  options: [
    { id: "phone", label: "phone", description: "", advice: [] },
    { id: "key", label: "key", description: "", advice: [] },
  ],
  selected: "key",
}
const OVER_PLACE: BackupScreen = { id: "place", place: PLACE, opened: "key", busy: false }

/** The browser's reads of the passkey refusals a sheet answers its own way, as the page binds them. */
const ERRORS = { passkey: { securityKeyWithoutPrf, sameManagerRefused } }

const sheet = (failure: BackupFailure, over: { under?: BackupScreen; canCancel?: boolean } = {}) =>
  failedSheet(
    { id: "failed", failure, canCancel: false, busy: false, checking: false, ...over },
    ERRORS,
  )

describe("failedSheet", () => {
  it("retries a closed prompt, back to the picker before an attempt is saved, else dropping it", () => {
    expect(sheet(backupFailure(closed(), "add", BACKUP_PASSKEY), { under: OVER_PLACE })).toEqual({
      kind: "closed",
      primary: "retry",
      secondary: "back",
    })
    expect(
      sheet(backupFailure(closed(), "fund", BACKUP_PASSKEY), { canCancel: true }).secondary,
    ).toBe("cancel")
  })

  it("sends a security key's refusal to the phone only where the picker offers it", () => {
    const key = backupFailure(new BackupPasskeyRefusedError("key-no-prf"), "add", BACKUP_PASSKEY)
    expect(sheet(key, { under: OVER_PLACE }).primary).toBe("phone")
    expect(sheet(key).primary).toBe("retry")
    const onPhone = { ...OVER_PLACE, place: { ...PLACE, selected: "phone" as const } }
    expect(sheet(key, { under: onPhone }).primary).toBe("retry")
    const unverified = backupFailure(
      new BackupPasskeyRefusedError("unverified"),
      "add",
      BACKUP_PASSKEY,
    )
    expect(sheet(unverified, { under: OVER_PLACE }).primary).toBe("retry")
  })

  it("returns a backup beside the sign-up passkey to the picker, with no retry", () => {
    const same = backupFailure(new BackupPasskeyRefusedError("same-manager"), "add", BACKUP_PASSKEY)
    expect(sheet(same, { under: OVER_PLACE })).toEqual({
      kind: "refused",
      primary: "back",
      secondary: "close",
    })
    // With no picker under it, the only way on leaves the flow.
    expect(sheet(same)).toEqual({ kind: "refused", secondary: "close" })
  })

  it("offers no retry for a credential id the account cannot store, only dropping the attempt", () => {
    const tooLong = backupFailure(new BackupCredentialIdLengthError(129), "approve", BACKUP_PASSKEY)
    expect(sheet(tooLong, { canCancel: true })).toEqual({ kind: "refused", primary: "cancel" })
  })

  it("always offers to read the keys again after another device's change", () => {
    const conflict = new BackupSetConflictError("keys", [], [])
    expect(sheet(backupFailure(conflict, "add", BACKUP_PASSKEY)).primary).toBe("keys")
    expect(
      sheet(backupFailure(conflict, "approve", BACKUP_PASSKEY), { canCancel: true }).primary,
    ).toBe("keys")
    expect(sheet(stateFailure("changed", signedRecord())).primary).toBe("keys")
  })

  it("rechecks a route that is not paying, and retries an unknown failure", () => {
    expect(sheet(stateFailure("route", signedRecord()), { canCancel: true })).toEqual({
      kind: "fees",
      primary: "check",
      secondary: "cancel",
    })
    expect(sheet(backupFailure(new Error("rpc"), "approve", BACKUP_PASSKEY))).toEqual({
      kind: "failed",
      primary: "retry",
    })
  })

  it("offers the passkey report on every sheet but fees and changed passkeys", () => {
    const offered = (
      ["closed", "refused", "changed", "failed", "fees", "damaged", "mismatch"] as const
    ).filter(offersReport)
    expect(offered).toEqual(["closed", "refused", "failed", "damaged", "mismatch"])
  })

  it("offers no retry for a session key this browser recorded wrong", () => {
    const mismatch = backupFailure(
      new WalletError("passkey.signerKeyMismatch"),
      "approve",
      BACKUP_PASSKEY,
    )
    expect(sheet(mismatch, { canCancel: true })).toEqual({
      kind: "mismatch",
      primary: "cancel",
    })
  })
})
