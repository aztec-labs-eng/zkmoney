// @vitest-environment node
/** What the backup passkey panel says for each failure. */
import { BackupCredentialIdLengthError } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { errorLine } from "../../../src/features/backupPasskey/BackupPasskeyPanel"
import { panelCopy } from "../../../src/features/backupPasskey/backupPasskeyCopy"
import { DepositReadError } from "../../../src/features/deposit/depositReadErrors"

describe("errorLine", () => {
  it("names a credential id the account cannot store, which no retry changes", () => {
    expect(errorLine(new BackupCredentialIdLengthError(129))).toBe(panelCopy.credentialIdTooLong)
  })

  it("shows a deposit read's own words", () => {
    const error = new DepositReadError("not a token")
    expect(errorLine(error)).toBe(error.message)
  })

  it("falls back to the generic line for any other failure", () => {
    expect(errorLine(new Error("rpc"))).toBe(panelCopy.unverifiable)
  })
})
