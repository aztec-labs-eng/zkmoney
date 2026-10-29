// Every job a CI workflow runs on a runner has a hard timeout. A reusable-workflow caller cannot
// take `timeout-minutes`; the called workflow sets its own on each job.
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const workflows = fileURLToPath(new URL("../workflows/", import.meta.url))

/** Names of the jobs that run on a runner but set no job-level `timeout-minutes`. */
export function jobsWithoutTimeout(source) {
  const lines = source.split("\n")
  const start = lines.indexOf("jobs:")
  if (start < 0) return []
  const jobs = []
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break
    const job = /^ {2}([\w-]+):\s*$/.exec(line)
    if (job) jobs.push({ name: job[1], keys: new Set() })
    const key = /^ {4}([\w-]+):/.exec(line)
    if (key && jobs.length > 0) jobs.at(-1).keys.add(key[1])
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
    "  untimed:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - run: true",
    "        timeout-minutes: 2",
  ].join("\n")
  assert.deepEqual(jobsWithoutTimeout(source), ["untimed"])
})
