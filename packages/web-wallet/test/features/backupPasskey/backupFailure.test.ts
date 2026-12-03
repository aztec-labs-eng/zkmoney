// @vitest-environment node
/** The error table: each failure's kind, where it shows, and what it had charged. */
import {
  operationIndex,
  WalletError,
  type BackupFundingOutcome,
  type OperationRecord,
} from "@obsidion/front-core"
import {
  BACKUP_REFUSAL_KINDS,
  BackupPasskeyRefusedError,
  markPasskeyWritten,
  parseUserAgent,
  PROTON_PASS,
  WINDOWS_HELLO,
} from "@obsidion/passkey-web"
import {
  AccountRecordMismatchError,
  BackupCredentialIdLengthError,
  BackupSetConflictError,
  RotationRouteNotLiveError,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import {
  backupFailure,
  charged,
  failureLine,
  failureScreen,
  stateFailure,
  type BackupStep,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFailure"
import { panelCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import catalogCopy from "@obsidion/wallet-features/errorCatalog.copy"
import { sent, signedRecord, word, BACKUP_PASSKEY } from "../../support/backupAdd"

const closed = () => new DOMException("closed", "NotAllowedError")
/** A failure after the passkey was created, which leaves it on the device. */
const leftover = (cause: unknown) =>
  new WalletError("backupPasskey.passkeyLeftover", undefined, { cause })
const IPHONE = parseUserAgent({
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like " +
    "Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
})
/** A record whose funding went out: still landing unless a chain fact holds it. */
const paid = (outcome?: BackupFundingOutcome) =>
  signedRecord({ phase: "published", ...sent(outcome ? { outcome } : {}) })
const NONE = operationIndex([])
/** The Operations holding `paid`'s withdraw, `state` with its hash. */
const withdrawn = (state: "sent" | "failed", over: Partial<OperationRecord> = {}) =>
  operationIndex([
    {
      operationId: "withdraw-attempt-1",
      flow: "withdraw",
      summary: "",
      state,
      startedAt: 5,
      txHash: word(0x101),
      ...(state === "failed" && { endedAt: 6 }),
      ...over,
    } as OperationRecord,
  ])
const screen = (error: unknown, step: BackupStep, record = signedRecord()) =>
  failureScreen(backupFailure(error, step, BACKUP_PASSKEY, charged(record, NONE)))

describe("backupFailure", () => {
  it("names each error the flow can throw", () => {
    const kinds: [unknown, string][] = [
      [closed(), "declined"],
      [new BackupPasskeyRefusedError("no-prf"), "refused"],
      [new BackupCredentialIdLengthError(129), "credential-too-long"],
      [
        new AccountRecordMismatchError({ l2Address: "0x1", rollupVersion: 6n }, undefined),
        "changed",
      ],
      [new BackupSetConflictError("nonce", [], []), "changed"],
      [new WalletError("account.firstPasskeyRequired"), "first-passkey"],
      [new RotationRouteNotLiveError("no subsidy"), "route-not-live"],
      [new WalletError("backupPasskey.fundingOpen", "open"), "funding-open"],
      [new WalletError("backupPasskey.notCancellable", "landed"), "not-cancellable"],
      [new WalletError("recovery.depositUnread"), "deposit-read"],
      [new Error("rpc"), "unknown"],
    ]
    for (const [error, kind] of kinds)
      expect(backupFailure(error, "approve", BACKUP_PASSKEY).kind).toBe(kind)
  })

  it("reads the cause of a failure after creation, and marks the passkey it left", () => {
    const failure = backupFailure(
      leftover(new BackupCredentialIdLengthError(9)),
      "add",
      BACKUP_PASSKEY,
    )
    expect(failure).toMatchObject({ kind: "credential-too-long", leftover: true })
    expect(backupFailure(markPasskeyWritten(closed()), "add", BACKUP_PASSKEY).leftover).toBe(true)
    expect(backupFailure(closed(), "add", BACKUP_PASSKEY).leftover).toBe(false)
  })
})

describe("charged", () => {
  it("counts a funding sent or still able to land, and none that never moved money", () => {
    expect(charged(undefined, NONE)).toBe("nothing")
    expect(charged(signedRecord(), NONE)).toBe("nothing")
    // Pending, its Operation sent or gone with the hash saved; then mined and swept.
    expect(charged(paid(), withdrawn("sent"))).toBe("funding")
    expect(charged(paid(), NONE)).toBe("funding")
    for (const outcome of ["mined", "swept"] as const)
      expect(charged(paid(outcome), NONE)).toBe("funding")
    // Its Operation failed with the hash, before the chain's word is saved: it may still land.
    expect(charged(paid(), withdrawn("failed"))).toBe("funding")
    expect(charged(paid(), withdrawn("failed", { cause: "dropped" }))).toBe("funding")
    // Never sent, reverted and dead.
    const unsent = paid().fundings.map(({ expiresAtMs: _, session: __, ...f }) => f)
    expect(charged(signedRecord({ phase: "published", fundings: unsent }), NONE)).toBe("nothing")
    expect(charged(paid("reverted"), withdrawn("failed"))).toBe("nothing")
    expect(charged(paid("dead"), withdrawn("failed", { cause: "dropped" }))).toBe("nothing")
  })
})

describe("failureScreen", () => {
  it("raises a closed prompt over the add and the payment, and keeps it on the approvals", () => {
    expect(screen(closed(), "add")).toBe("failed")
    expect(screen(closed(), "fund")).toBe("failed")
    expect(screen(closed(), "approve")).toBe("inline")
    expect(screen(closed(), "move")).toBe("inline")
  })

  it("ends an unknown failure before paying on its own sheet, and keeps it on the tracker after", () => {
    for (const step of ["add", "approve", "fund"] as const)
      expect(screen(new Error("rpc"), step)).toBe("failed")
    expect(screen(new Error("rpc"), "fund", paid())).toBe("inline")
    for (const step of ["move", "cancel", "recover", "finish", "resume"] as const)
      expect(screen(new Error("rpc"), step)).toBe("inline")
  })

  it("sends a missing route to the network's sheet and a backup session to the first passkey's", () => {
    expect(screen(new RotationRouteNotLiveError("off"), "approve")).toBe("unavailable")
    expect(screen(new RotationRouteNotLiveError("off"), "resume")).toBe("inline")
    const firstPasskey = new WalletError("account.firstPasskeyRequired")
    expect(screen(firstPasskey, "resume")).toBe("firstPasskey")
    expect(screen(firstPasskey, "move")).toBe("firstPasskey")
  })

  it("raises another device's change over a tap, and leaves the driver's run to retry it", () => {
    expect(screen(new BackupSetConflictError("keys", [], []), "approve")).toBe("failed")
    expect(screen(new BackupSetConflictError("keys", [], []), "resume")).toBe("inline")
  })

  it("keeps the refusals and the recovery's own reads on the screen they came from", () => {
    expect(screen(new BackupPasskeyRefusedError("provider"), "add")).toBe("failed")
    expect(screen(new BackupCredentialIdLengthError(129), "approve")).toBe("failed")
    expect(screen(new WalletError("backupPasskey.notCancellable", "x"), "cancel")).toBe("inline")
    expect(screen(new WalletError("backupPasskey.fundingOpen", "x"), "fund")).toBe("inline")
    expect(screen(new WalletError("recovery.depositUnread"), "recover")).toBe("inline")
  })

  it("gives a state the record is in its own sheet, with what it charged", () => {
    for (const kind of ["changed", "route", "corrupt"] as const) {
      expect(failureScreen(stateFailure(kind, charged(signedRecord(), NONE)))).toBe("failed")
      expect(stateFailure(kind, charged(paid(), NONE)).charged).toBe("funding")
    }
  })
})

describe("failureLine", () => {
  const line = (error: unknown) => failureLine(backupFailure(error, "add", BACKUP_PASSKEY))

  it("names a credential id the account cannot store, and shows the words of a deposit read's cause", () => {
    expect(line(new BackupCredentialIdLengthError(129))).toBe(panelCopy.credentialIdTooLong)
    const unread = (cause: unknown) =>
      new WalletError("recovery.depositUnread", undefined, { cause })
    expect(line(unread(new WalletError("recovery.wrongChain")))).toBe(
      catalogCopy["recovery.wrongChain"],
    )
    expect(line(unread(new Error("Switch networks and try again.")))).toBe(catalogCopy.unknown)
    expect(line(new Error("rpc"))).toBe(panelCopy.unverifiable)
  })

  it("adds the leftover line once when a passkey was written before the failure", () => {
    const written = markPasskeyWritten(closed())
    const declinedLeft = `${panelCopy.declined} ${panelCopy.leftoverPasskey}`
    // A line with no full stop of its own gets one before the leftover line.
    const failedLeft = `${panelCopy.unverifiable}. ${panelCopy.leftoverPasskey}`
    expect(line(written)).toBe(declinedLeft)
    expect(line(leftover(written))).toBe(declinedLeft)
    expect(line(leftover(new Error("seal broke")))).toBe(failedLeft)
    expect(line(closed())).toBe(panelCopy.declined)
  })

  it("says why a passkey can't be a backup, in the refusal's own words", () => {
    for (const kind of BACKUP_REFUSAL_KINDS) {
      const refusal = markPasskeyWritten(new BackupPasskeyRefusedError(kind))
      if (refusal.removalAdvice) continue
      expect(line(refusal)).toBe([refusal.message, panelCopy.leftoverPasskey].join(" "))
      expect(line(leftover(refusal))).toBe(line(refusal))
    }
  })

  it("keeps a refusal's own removal advice instead of the leftover line", () => {
    for (const refusal of [
      new BackupPasskeyRefusedError("no-prf", { providerName: WINDOWS_HELLO }),
      new BackupPasskeyRefusedError("provider", { providerName: PROTON_PASS, userAgent: IPHONE }),
      new BackupPasskeyRefusedError("key-no-prf"),
    ])
      expect(line(markPasskeyWritten(refusal))).toBe(refusal.message)
  })
})
