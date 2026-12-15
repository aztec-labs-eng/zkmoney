// @vitest-environment node
/** A coded refusal from the add or the older network's signer names its failure by its code. */
import { WalletError, type ErrorCode } from "@obsidion/core/errors"
import { describe, expect, it } from "vitest"
import { panelCopy } from "../../../src/backupPasskey/backupPasskeyCopy"
import {
  backupFailure,
  failureLine,
  failureScreen,
} from "../../../src/flows/backupPasskey/backupFailure"
import type { BackupScreenPasskey } from "../../../src/flows/backupPasskey/backupScreen"

/** No passkey failure: a coded refusal reads none. */
const PASSKEY: BackupScreenPasskey = {
  isCancelled: () => false,
  written: () => false,
  providerName: () => undefined,
}

describe("backupFailure", () => {
  it.each([
    ["backupPasskey.firstPasskeyRequired", "first-passkey"],
    ["backupPasskey.upgradeUnfinished", "upgrade"],
  ] as [ErrorCode, string][])("names %s as %s", (code, kind) => {
    expect(backupFailure(new WalletError(code), "approve", PASSKEY).kind).toBe(kind)
  })

  it("names a switch held for a Savings move on the resume's own line", () => {
    const failure = backupFailure(new WalletError("backupPasskey.savingsMoving"), "resume", PASSKEY)
    expect(failure.kind).toBe("savings-moving")
    expect(failureLine(failure)).toBe(panelCopy.savingsMoving)
  })

  it("shows a switch held while the Savings moves are unread as the step's own screen", () => {
    const failure = backupFailure(new WalletError("backupPasskey.savingsUnread"), "resume", PASSKEY)
    expect(failure.kind).toBe("savings-unread")
    expect(failureScreen(failure)).toBe("entry")
  })

  it("names every other code the backup steps throw as a plain error, with its line", () => {
    const plain = backupFailure(new Error("plain"), "approve", PASSKEY)
    for (const code of [
      "backupPasskey.attemptGone",
      "backupPasskey.recordMoved",
      "backupPasskey.fundingUnsaved",
      "backupPasskey.recordStripped",
      "backupPasskey.attemptPending",
      "backupPasskey.changeUnsigned",
      "backupPasskey.changeMismatch",
      "backupPasskey.depositUnread",
      "backupPasskey.noFactory",
      "backupPasskey.recordDamaged",
      "account.locked",
      "wallet.notReady",
      "node.blockUnread",
      "invariant",
    ] as ErrorCode[]) {
      const failure = backupFailure(new WalletError(code), "approve", PASSKEY)
      expect([code, failure.kind, failureLine(failure)]).toEqual([
        code,
        plain.kind,
        failureLine(plain),
      ])
    }
  })
})
