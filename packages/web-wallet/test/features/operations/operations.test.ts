/**
 * An operation's record carries what its notification says: a send that handed off before its proof
 * fails with words from the flow's error.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { runOperation, type OperationRecord } from "@obsidion/front-core"
import { activeNamespace, closeSession, switchSession } from "../../../src/session/session"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { testPage, testCore } from "../../support/page"
import { tabLineOf } from "../../../src/features/operations/operations"
import { operationText } from "../../../src/features/operations/operationEntries"
import { sponsorshipErrorCopy } from "../../../src/features/allowance/sponsorshipError"
import { operationRecord, testOperations, testSession } from "../../support/operations"

/** An ended operation's description: its summary, then the words for how it ended. */
const described = (summary: string, words: string) => [summary, words].join(". ")

beforeEach(() => {
  localStorage.clear()
  switchSession(activeNamespace(testCore().device), pageSessionDeps(testPage()))
})

afterEach(() => {
  closeSession()
})

describe("runOperation", () => {
  it.each([
    ["Assertion failed: Gas settings exceed whitelist max_fee", /network fees are too high/],
    ["Assertion failed: allowance exhausted", /no sponsored transactions left/],
  ])(
    "fails, not drops, a send whose screen handed off before proving began: %s",
    async (refusal, copy) => {
      const failed = runOperation(
        testSession(),
        { operationId: "op-h", flow: "send", summary: "$1" },
        async () => {
          await testOperations().apply("op-h", { type: "handedOff", at: Date.now() })
          throw new Error(refusal)
        },
      )
      await expect(failed).rejects.toThrow(refusal)
      const record = operationRecord("op-h")
      expect(record).toMatchObject({ state: "failed", error: refusal })
      const { description } = operationText(record!)
      expect(description).toBe(
        described("$1", sponsorshipErrorCopy(refusal, "contact:send")!.message),
      )
      expect(description).toMatch(copy)
    },
  )
})

describe("tabLineOf", () => {
  const record = (state: string) => ({ operationId: "t", flow: "send", state } as OperationRecord)

  it("keeps the tab while this page proves the operation, and frees it once sent", () => {
    expect(tabLineOf(record("local"), true)).toBe("keep")
    expect(tabLineOf(record("sent"), true)).toBe("safe")
    expect(tabLineOf(record("sent"), false)).toBe("safe")
  })

  it("says nothing for a record no flow in this page runs, one that ended, or none", () => {
    expect(tabLineOf(record("local"), false)).toBeUndefined()
    expect(tabLineOf(record("settled"), true)).toBeUndefined()
    expect(tabLineOf(null, true)).toBeUndefined()
  })
})
