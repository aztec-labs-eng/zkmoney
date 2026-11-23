/**
 * An ended operation's entry: the panel reads which operation it stands for off its id, and its
 * failure takes the flow's own refusal first, then the sponsor's, then the activity row's or the
 * store's cause, and the flow's thrown text last.
 */
import { describe, expect, it } from "vitest"
import type { OperationRecord } from "@obsidion/front-core/headless"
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
  const NAMED = "the flow's words"
  const REFUSED = "the sponsor's words"
  const words: FailureWords = {
    interrupted: (flow) => (flow === "paylink-claim" ? ROW : undefined),
    named: (flow, error) => (flow === "paylink-claim" && error === "window" ? NAMED : undefined),
    refused: (error, context) => (error === "sponsor" ? [REFUSED, context].join(" ") : undefined),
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

  it("takes the flow's own refusal alone, before the sponsor's", () => {
    expect(failed({ flow: "paylink-claim", error: "window" })).toBe(NAMED)
    expect(failed({ flow: "paylink-claim", error: "sponsor" })).toBe(
      line([REFUSED, "paylink-claim"].join(" ")),
    )
  })

  it("reports the sponsor's refusal under the context the flow's screen reports under", () => {
    expect(failed({ error: "sponsor" })).toBe(line([REFUSED, "contact:send"].join(" ")))
  })

  it("takes the activity row's tab-close text over the store's, where the row writes one", () => {
    expect(failed({ flow: "paylink-claim", cause: "interrupted" })).toBe(line(ROW))
    expect(failed({ cause: "interrupted" })).toBe(line(copy.failure.interrupted, copy.failure.kept))
  })

  it("falls back to the flow's thrown text for an error nobody names", () => {
    expect(failed({ error: "boom" })).toBe(line(copy.failure.thrown, copy.failure.kept))
  })
})
