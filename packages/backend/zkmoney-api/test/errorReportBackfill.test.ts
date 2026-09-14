import { describe, expect, it } from "vitest"
import {
  parseBackfillArgs,
  backfillTier,
  BackfillUsageError,
  backfillErrorMessage,
} from "../src/posthog/errorReportBackfill.js"
const args = [
  "--env",
  "staging",
  "--from",
  "2026-08-01T00:00:00Z",
  "--to",
  "2026-09-01T00:00:00Z",
  "--limit",
  "100",
]
describe("report backfill arguments", () => {
  it("requires bounds and defaults to a read-only preview without legacy classification", () => {
    expect(parseBackfillArgs(args)).toMatchObject({
      environment: "staging",
      limit: 100,
      afterId: "0",
      apply: false,
      classifyLegacy: false,
    })
    expect(
      parseBackfillArgs([...args, "--apply", "--classify-legacy", "--after-id", "34"]),
    ).toMatchObject({ apply: true, classifyLegacy: true, afterId: "34" })
  })
  it.each([
    [],
    args.slice(2),
    [...args, "--env", "production"],
    [...args, "--unknown"],
    [...args, "--after-id", "-1"],
    args.map((a) => (a === "100" ? "10001" : a)),
    args.map((a) => (a === "2026-09-01T00:00:00Z" ? "2026-07-01T00:00:00Z" : a)),
  ])("rejects missing, repeated or invalid bounds: %j", (...argv) => {
    expect(() => parseBackfillArgs(argv as string[])).toThrow()
  })
})

describe("backfill diagnostics", () => {
  it("prints validation and tier errors", () => {
    for (const action of [
      () =>
        parseBackfillArgs(args.map((arg) => (arg === "2026-08-01T00:00:00Z" ? "yesterday" : arg))),
      () => parseBackfillArgs([...args, "--unknown"]),
      () => backfillTier("production", { OBSIDION_TIER: "staging" }),
      () => backfillTier("staging", {}),
    ]) {
      try {
        action()
        expect.fail("expected a usage error")
      } catch (error) {
        expect(backfillErrorMessage(error)).toBe((error as Error).message)
      }
    }
    expect(backfillErrorMessage(new BackfillUsageError("DATABASE_URL is required"))).toBe(
      "DATABASE_URL is required",
    )
    expect(backfillTier("production", { OBSIDION_TIER: "prod" })).toBe("prod")
  })
  it("prints database and network codes without infrastructure messages or report contents", () => {
    for (const code of ["28P01", "42P01", "ECONNREFUSED"]) {
      const message = backfillErrorMessage(
        Object.assign(new Error("private report body"), { code }),
      )
      expect(message).toContain(code)
      expect(message).not.toContain("private report body")
    }
    expect(backfillErrorMessage(new Error("private report body"))).not.toContain(
      "private report body",
    )
    expect(backfillErrorMessage({ code: "private report body" })).not.toContain(
      "private report body",
    )
  })
})
