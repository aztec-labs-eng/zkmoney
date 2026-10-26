import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { test, type TestContext } from "node:test"

const root = fileURLToPath(new URL("../../../..", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")
const action = read(".github/actions/ci-cache/action.yml")
const policy = action
  .match(/      run: \|\n((?: {8}.*\n|\n)+)/)![1]
  .split("\n")
  .map((line) => line.slice(8))
  .join("\n")

function shell(t: TestContext, script: string, env: NodeJS.ProcessEnv) {
  const dir = mkdtempSync(join(tmpdir(), "ci-cache-workflow-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = join(dir, "output")
  const environment = join(dir, "env")
  const result = spawnSync("bash", ["-c", script], {
    env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_ENV: environment, ...env },
    encoding: "utf8",
  })
  assert.equal(result.status, 0, result.stderr)
  return readFileSync(output, "utf8")
}

test("the executed credential policy denies PR and dispatch writes", (t) => {
  const base = {
    MODE: "write",
    CI_CACHE_URL: "s3://offline-test/cache",
    READ_ROLE: "reader",
    WRITE_ROLE: "writer",
    DEFAULT_BRANCH: "main",
  }
  for (const [event, ref, allowed] of [
    ["pull_request", "refs/pull/1/merge", false],
    ["workflow_dispatch", "refs/heads/main", false],
    ["push", "refs/heads/main", true],
    ["push", "refs/heads/next", true],
    ["push", "refs/heads/alpha", true],
    ["push", "refs/heads/main-extra", false],
    ["schedule", "refs/heads/main", true],
    ["schedule", "refs/heads/next", false],
  ] as const) {
    const output = shell(t, policy, { ...base, GITHUB_EVENT_NAME: event, GITHUB_REF: ref })
    assert.match(output, new RegExp(`enabled=${allowed}\\n`), `${event} ${ref}`)
    assert.match(output, new RegExp(`role=${allowed ? "writer" : ""}\\n`))
  }
})

test("the hosted record entry needs neither pnpm nor installed workspace dependencies", () => {
  const envelope = { version: 1, plan: { version: 6 }, units: [], executionId: "offline-record" }
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "scripts/ci-cache.ts", "record"], {
    cwd: root,
    encoding: "utf8",
    env: {
      PATH: "/nonexistent",
      GITHUB_ACTIONS: "true",
      CI_CACHE_WRITE: "true",
      CI_CACHE_URL: "s3://offline-test/cache",
      CI_CACHE_CONTEXT: "offline-runtime",
      GITHUB_EVENT_NAME: "push",
      GITHUB_REF: "refs/heads/next",
      CI_CACHE_PLAN_JSON: JSON.stringify(envelope),
      RESULTS: "{}",
    },
  })
  assert.equal(result.status, 0, result.stderr)
})
