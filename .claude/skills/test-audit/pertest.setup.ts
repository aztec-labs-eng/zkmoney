// Vitest setup file: records V8 precise coverage of the package's own code for each test.
// run-pertest.sh copies it into the package (Vite refuses setup files outside the root).
import { Session } from "node:inspector/promises"
import { appendFileSync } from "node:fs"
import { threadId } from "node:worker_threads"
import { afterAll, afterEach, beforeEach } from "vitest"

const ROOT = process.env.PERTEST_ROOT!.replace(/\/$/, "") + "/"
const OUT = `${process.env.PERTEST_OUT}/${process.pid}-${threadId}.jsonl`

const session = new Session()
session.connect()
await session.post("Profiler.enable")
await session.post("Profiler.startPreciseCoverage", { callCount: true, detailed: true })

const fullName = (t: any): string =>
  (t.suite && t.suite.name ? fullName(t.suite) + " > " : "") + t.name
const own = (url: string) =>
  url.includes(ROOT) && !url.includes("/node_modules/") && !/\/test\/|\.test\./.test(url)

async function record(file: string, test: string) {
  const { result } = await session.post("Profiler.takePreciseCoverage") // also resets the counters
  const scripts = result
    .filter((s: any) => own(s.url))
    .map((s: any) => ({
      url: s.url.slice(s.url.indexOf(ROOT) + ROOT.length),
      r: s.functions.flatMap((f: any) => f.ranges.map((r: any) => [r.startOffset, r.endOffset, r.count])),
    }))
  appendFileSync(OUT, JSON.stringify({ file, test, scripts }) + "\n")
}

// Imports, beforeAll and afterAll run outside any test. They are recorded as "(setup)", which
// counts toward coverage but is never a deletion candidate. Vitest runs after-hooks in reverse
// order, so this afterAll runs after the test file's own. Vitest parses a suite hook's first
// parameter as fixtures, so it must be destructured; the suite is the second.
beforeEach(async (ctx: any) => record(ctx.task.file.name, "(setup)"))
afterEach(async (ctx: any) => record(ctx.task.file.name, fullName(ctx.task)))
afterAll(async ({}, suite: any) => record((suite.file ?? suite).name, "(setup)"))
