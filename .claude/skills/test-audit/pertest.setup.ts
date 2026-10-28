// Vitest setup file: records V8 precise coverage of the package's own code for each test.
// run-pertest.sh copies it into the package (Vite refuses setup files outside the root).
// Needs `globals: true`; every package config here sets it.
import { Session } from "node:inspector/promises"
import { appendFileSync } from "node:fs"
import { threadId } from "node:worker_threads"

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

beforeEach(async () => {
  await session.post("Profiler.takePreciseCoverage") // resets the counters
})

afterEach(async (ctx: any) => {
  const { result } = await session.post("Profiler.takePreciseCoverage")
  const scripts = result
    .filter((s: any) => own(s.url))
    .map((s: any) => ({
      url: s.url.slice(s.url.indexOf(ROOT) + ROOT.length),
      r: s.functions.flatMap((f: any) => f.ranges.map((r: any) => [r.startOffset, r.endOffset, r.count])),
    }))
  appendFileSync(OUT, JSON.stringify({ file: ctx.task.file.name, test: fullName(ctx.task), scripts }) + "\n")
})
