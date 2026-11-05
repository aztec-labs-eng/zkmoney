// @vitest-environment node
/** Where the Passkeys panel's previous-account row stands, and what it says a check found. */
import { describe, expect, it } from "vitest"
import type { BackupRotationPhase, BackupRotationRecord } from "@obsidion/front-core"
import {
  heldHoldings,
  previousAccountView,
} from "../../../src/features/backupPasskey/previousAccountView"
import type { PreviousAccountState } from "../../../src/features/backupPasskey/previousAccountWatcher"

const CENT = 10n ** 16n
const PREVIOUS = `0x${"0a".repeat(32)}`
const main = (amount: bigint) => ({ kind: "main" as const, amount, dust: CENT })
const FOUND: PreviousAccountState = {
  address: PREVIOUS,
  holdings: [main(1234n * CENT)],
  signs: true,
  moving: false,
  checking: false,
  refusals: 0,
}
const rotation = (phase: BackupRotationPhase, source = PREVIOUS) =>
  ({ phase, rotation: { builtOver: { l2Address: source } } } as unknown as BackupRotationRecord)
const view = (over: Partial<PreviousAccountState>, rotations = [] as never) =>
  previousAccountView({ ...FOUND, ...over }, rotations)

describe("previousAccountView", () => {
  it("is unread before a check, and empty when it found only dust", () => {
    expect(view({ holdings: undefined })).toBe("unread")
    expect(view({ holdings: [main(CENT - 1n)] })).toBe("empty")
    expect(view({ moving: true })).toBe("moving")
  })

  it("says funds may still wait when a check found nothing but its claims pass fell short", () => {
    const nothing = { holdings: [main(0n)], claimsIncomplete: true }
    expect(view(nothing)).toBe("incomplete")
    expect(view({ ...nothing, signs: false })).toBe("backupUnclaimed")
    expect(view({ claimsIncomplete: true })).toBe("move")
  })

  it("says the check could not finish when it failed with nothing found, even before a read", () => {
    expect(view({ holdings: undefined, address: undefined, checkFailed: true })).toBe("incomplete")
    expect(view({ holdings: [main(0n)], checkFailed: true, signs: false })).toBe("incomplete")
    expect(view({ checkFailed: true })).toBe("move")
  })

  it("offers the move only on a root session no unfinished rotation of this account moves", () => {
    expect(view({})).toBe("move")
    expect(view({ signs: false })).toBe("backupSession")
    expect(view({}, "unreadable" as never)).toBe("rotationsUnread")
    expect(view({}, [rotation("rerooted")] as never)).toBe("resume")
    expect(
      view({}, [rotation("done"), rotation("rerooted", `0x${"0b".repeat(32)}`)] as never),
    ).toBe("move")
  })

  it("retries a spend refusal until three in a row or a cap below 1, and any other failure", () => {
    const spend = { kind: "refused", reason: "spend", amount: 8n * CENT } as const
    expect(view({ lastResult: spend, refusals: 1, cap: 4n * CENT })).toBe("refused")
    expect(view({ lastResult: spend, refusals: 3 })).toBe("stuck")
    expect(view({ lastResult: spend, refusals: 1, cap: 0n })).toBe("stuck")
    expect(view({ lastResult: { kind: "failed", error: new Error("node down") } })).toBe("failed")
  })
})

describe("heldHoldings", () => {
  it("leaves out dust, keeping a Savings holding without a price", () => {
    const savings = { kind: "savings" as const, amount: 4n * CENT, dust: CENT }
    expect(heldHoldings([main(1234n * CENT), main(CENT - 1n), savings])).toEqual([
      main(1234n * CENT),
      savings,
    ])
    expect(heldHoldings(undefined)).toEqual([])
  })
})
