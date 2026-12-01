/**
 * An ended operation's entry: the panel reads which operation it stands for off its id, and its
 * failure takes the flow's own refusal first, then the sponsor's by its code, then the activity
 * row's or the store's cause, and the flow's thrown text last. A record saved before failures were
 * codes loads with the code its message named, and reads as it did.
 */
import { describe, expect, it } from "vitest"
import type { SponsorshipRefusalCode } from "@obsidion/core/errors"
import {
  createOperations,
  encodeRecord,
  loadRecords,
  memoryBackend,
  openDatabase,
  type OperationRecord,
} from "@obsidion/front-core/headless"
import { errorCatalog } from "../../src/errorCatalog"
import copy from "../../src/operations/operation.copy"
import {
  operationIdOf,
  operationText,
  type FailureWords,
} from "../../src/operations/operationEntries"

describe("operationIdOf", () => {
  it("reads the operation an operation entry stands for, and none for any other entry", () => {
    expect(operationIdOf("operation:op1")).toBe("op1")
    expect(operationIdOf("receive:0xaa")).toBeUndefined()
  })
})

describe("operationText", () => {
  const SUMMARY = "$1"
  const ROW = "the row's words"
  const words: FailureWords = {
    interrupted: (flow) => (flow === "paylink-claim" ? ROW : undefined),
  }
  const failed = (record: Partial<OperationRecord>) =>
    operationText(
      {
        operationId: "o",
        flow: "send",
        state: "failed",
        summary: SUMMARY,
        ...record,
      } as OperationRecord,
      words,
    ).description
  const line = (...parts: string[]) => [SUMMARY, parts.join("")].join(". ")

  it("takes the flow's own refusal alone, and the sponsor's after the summary", () => {
    const closed = { code: "paylink.windowClosed" } as const
    expect(failed({ flow: "paylink-claim", failure: closed })).toBe(
      errorCatalog["paylink.windowClosed"].words,
    )
    expect(failed({ flow: "paylink-claim", failure: { code: "sponsorship.paused" } })).toBe(
      line(errorCatalog["sponsorship.paused"].words),
    )
  })

  it("takes the activity row's tab-close text over the store's, where the row writes one", () => {
    expect(failed({ flow: "paylink-claim", cause: "interrupted" })).toBe(line(ROW))
    expect(failed({ cause: "interrupted" })).toBe(line(copy.failure.interrupted, copy.failure.kept))
  })

  it("falls back to the flow's thrown text for an error nobody names", () => {
    expect(failed({ failure: { code: "tx.failed" } })).toBe(
      line(copy.failure.thrown, copy.failure.kept),
    )
  })
})

describe.each(["1", "2"])(
  "a failed record a version %s store saved before failures were codes",
  (version) => {
    const refused = (code: SponsorshipRefusalCode) => `$1. ${errorCatalog[code].words}`
    const exhausted = "Assertion failed: allowance exhausted"
    it.each([
      [
        "send",
        "Insufficient fee payer balance",
        "sponsorship.paused",
        refused("sponsorship.paused"),
      ],
      [
        "paylink-claim",
        "Assertion failed: gas settings exceed whitelist max_fee",
        "sponsorship.feesTooHigh",
        refused("sponsorship.feesTooHigh"),
      ],
      ...(["send", "withdraw", "paylink-create", "deposit", "request-link"] as const).map(
        (flow) =>
          [
            flow,
            exhausted,
            "sponsorship.allowanceExhausted",
            refused("sponsorship.allowanceExhausted"),
          ] as const,
      ),
      ["paylink-claim", exhausted, "unknown", `$1. ${copy.failure.thrown}`],
      [
        "paylink-claim",
        "Assertion failed: window not open",
        "paylink.windowNotOpen",
        errorCatalog["paylink.windowNotOpen"].words,
      ],
      [
        "paylink-claim",
        "Invalid expiration timestamp",
        "paylink.windowClosed",
        errorCatalog["paylink.windowClosed"].words,
      ],
      [
        "migration-arrival",
        "Insufficient fee payer balance",
        "sponsorship.paused",
        copy.migrationArrival,
      ],
    ] as const)(
      "a %s that failed with %j loads as %s and reads as it did",
      async (flow, error, code, words) => {
        const saved = {
          operationId: "o",
          flow,
          summary: "$1",
          state: "failed",
          startedAt: 1,
          endedAt: 2,
        }
        const entries = new Map([
          ["acct/meta/operations", version],
          ["acct/operations/o", encodeRecord({ ...saved, error, failure: { code: "unknown" } })],
        ])
        const operations = createOperations({
          db: openDatabase(memoryBackend(entries)),
          now: () => 3,
        })
        const [record] = await loadRecords(operations.view)
        expect(record).toEqual({ ...saved, failure: { code } })
        expect(operationText(record!, { interrupted: () => undefined }).description).toBe(words)
      },
    )
  },
)
