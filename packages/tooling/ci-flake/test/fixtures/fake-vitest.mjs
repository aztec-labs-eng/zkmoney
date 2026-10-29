// Stands in for `vitest run`: each call plays the next step of FAKE_PLAN and writes a Vitest JSON
// report to the --outputFile.json path. FAKE_STATE counts calls and records each call's arguments.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const state = process.env.FAKE_STATE
const calls = resolve(state, "calls.jsonl")
const call = existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean).length : 0
const args = process.argv.slice(2)
appendFileSync(calls, `${JSON.stringify(args)}\n`)
const step = JSON.parse(process.env.FAKE_PLAN)[call]
console.log(`fake vitest call ${call + 1}`)
if (step.hang) {
  writeFileSync(resolve(state, "hang.pid"), String(process.pid))
  setInterval(() => {}, 1000)
} else if (step.crash) {
  console.log(step.crash)
  process.exit(1)
}
if (step.hang) await new Promise(() => {})
const out = args.find((arg) => arg.startsWith("--outputFile.json="))?.split("=")[1]
const byFile = new Map()
for (const test of step.tests) {
  const file = resolve(process.cwd(), test.file)
  if (!byFile.has(file)) byFile.set(file, [])
  byFile.get(file).push({
    ancestorTitles: ["suite"],
    title: test.name,
    status: test.status,
    failureMessages: test.status === "failed" ? [test.message ?? "AssertionError"] : [],
  })
}
writeFileSync(
  out,
  JSON.stringify({
    testResults: [...byFile].map(([name, assertionResults]) => ({
      name,
      status: assertionResults.some((test) => test.status === "failed") ? "failed" : "passed",
      assertionResults,
    })),
  }),
)
process.exit(step.tests.some((test) => test.status === "failed") ? 1 : 0)
