import { describe, expect, it } from "vitest"
import { parseBackfillArgs } from "../src/posthog/errorReportBackfill.js"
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
