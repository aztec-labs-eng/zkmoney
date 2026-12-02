// @vitest-environment node
/** A coded refusal from the add or the older network's signer names its failure by its code. */
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { backupFailure } from "../../../src/flows/backupPasskey/backupFailure"
import type { BackupScreenPasskey } from "../../../src/flows/backupPasskey/backupScreen"

/** No passkey failure: a coded refusal reads none. */
const PASSKEY: BackupScreenPasskey = {
  isCancelled: () => false,
  written: () => false,
  backupRefusal: () => undefined,
  providerName: () => undefined,
}

describe("backupFailure", () => {
  it.each([
    ["backupPasskey.firstPasskeyRequired", "first-passkey"],
    ["backupPasskey.upgradeUnfinished", "upgrade"],
  ] as [ErrorCode, string][])("names %s as %s", (code, kind) => {
    expect(backupFailure(new WalletError(code), "approve", PASSKEY).kind).toBe(kind)
  })
})
