// Every job a CI workflow runs on a runner has a hard timeout. A reusable-workflow caller cannot
// take `timeout-minutes`; the called workflow sets its own on each job.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const workflows = fileURLToPath(new URL("../workflows/", import.meta.url))

/** Names of the jobs that run on a runner but set no job-level `timeout-minutes`. */
export function jobsWithoutTimeout(source) {
  // Drop comments, then refuse any job-level form this scan cannot read rather than pass it.
  const lines = source
    .split("\n")
    .filter((line) => line.trim() !== "" && !/^\s*#/.test(line))
    .map((line) => line.replace(/\s+#.*$/, ""))
  const start = lines.indexOf("jobs:")
  if (start < 0) return []
  const jobs = []
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break
    const indent = /^ */.exec(line)[0].length
    if (indent === 2) {
      const job = /^ {2}([\w-]+):$/.exec(line)
      if (!job) throw new Error(`unsupported job declaration: ${line.trim()}`)
      jobs.push({ name: job[1], keys: new Set() })
    } else if (indent === 4) {
      const key = /^ {4}([\w-]+):/.exec(line)
      if (!key || jobs.length === 0) throw new Error(`unsupported job key: ${line.trim()}`)
      jobs.at(-1).keys.add(key[1])
    } else if (indent < 6) {
      throw new Error(`unsupported indentation under jobs: ${line.trim()}`)
    }
  }
  return jobs
    .filter(({ keys }) => keys.has("runs-on") && !keys.has("timeout-minutes"))
    .map(({ name }) => name)
}

test("every executable CI job sets timeout-minutes", () => {
  const files = readdirSync(workflows).filter((file) => /^ci.*\.yml$/.test(file))
  assert.ok(files.includes("ci.yml"))
  const missing = files.flatMap((file) =>
    jobsWithoutTimeout(readFileSync(workflows + file, "utf8")).map((job) => `${file}: ${job}`),
  )
  assert.deepEqual(
    missing,
    [],
    "add timeout-minutes to each job (see docs/conventions/ci-timeouts.md)",
  )
})

test("the scan reads job-level keys only", () => {
  const source = [
    "on: push",
    "jobs:",
    "  timed:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 5",
    "  caller:",
    "    uses: ./.github/workflows/ci-packages.yml",
    "# a comment between jobs",
    "  untimed: # no budget",
    "    runs-on: ubuntu-latest # comment",
    "    steps:",
    "      - run: true",
    "        timeout-minutes: 2",
  ].join("\n")
  assert.deepEqual(jobsWithoutTimeout(source), ["untimed"])
})

test("the scan refuses job forms it cannot read", () => {
  for (const job of ['  "quoted":', "  inline: { runs-on: ubuntu-latest }", "   odd:"])
    assert.throws(() => jobsWithoutTimeout(`jobs:\n${job}\n    runs-on: x`), /unsupported/)
})
