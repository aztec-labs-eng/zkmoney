// Run: node --test .github/scripts/assert-oxide-pin-on-main.test.mjs
// The script runs in a throwaway wallet repository, checked out as ci-oxide-pin.yml checks it
// out, with `gh` replaced by a stub that answers oxide's compare API from the history below.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, test } from "node:test"

const scripts = fileURLToPath(new URL(".", import.meta.url))
const workflow = readFileSync(join(scripts, "../workflows/ci-oxide-pin.yml"), "utf8")
const jobIf = /^ {4}if: \|\n((?: {6}.*\n)+)/m.exec(workflow)[1]
const pinBase = /PIN_BASE: \$\{\{(.*)\}\}/.exec(workflow)[1]
const fetchDepth = /fetch-depth: (\d+)/.exec(workflow)?.[1] ?? "1"

// Oxide's commits, each with its parents. `a4` is main's tip and merges the side branch `b1`,
// so `b1` is on main while neither it nor `a3` holds the other. `c1` is a branch main has not
// merged.
const history = { a1: [], a2: ["a1"], a3: ["a2"], b1: ["a1"], a4: ["a3", "b1"], c1: ["a3"] }
// A commit's name stands for its SHA in what the script prints.
const sha = (commit) => commit.padEnd(40, "0")
const named = (output) => output.replace(/\b([a-d]\d)0{38}\b/g, "$1")

/** `gh api repos/aztec-labs-eng/oxide/compare/<base>...<head> --jq <filter>`, from `history`. */
function gh(history) {
  const [path, , filter] = process.argv.slice(3)
  const [base, head] = (/^repos\/aztec-labs-eng\/oxide\/compare\/(.+)\.\.\.(.+)$/.exec(path) ?? [])
    .slice(1)
    .map((ref) => (ref === "main" ? "a4" : ref.slice(0, 2)))
  if (!history[base] || !history[head]) {
    // As gh does on a failed call: the error body on stdout, and a non-zero exit.
    console.log('{"message":"Not Found","status":"404"}')
    process.exit(1)
  }
  const reach = (commit, seen = new Set()) => {
    if (seen.has(commit)) return seen
    seen.add(commit)
    for (const parent of history[commit]) reach(parent, seen)
    return seen
  }
  const ahead = [...reach(head)].filter((commit) => !reach(base).has(commit)).length
  const behind = [...reach(base)].filter((commit) => !reach(head).has(commit)).length
  const compare = {
    status: ahead ? (behind ? "diverged" : "ahead") : behind ? "behind" : "identical",
    ahead_by: ahead,
    behind_by: behind,
  }
  const field = (name) => compare[name.slice(1)]
  const interpolated = /^"(.*)"$/
    .exec(filter)?.[1]
    .replace(/\\\((\.\w+)\)/g, (_, name) => field(name))
  console.log(interpolated ?? field(filter))
}

/** A workflow expression's value for one event, for the operators and `contains` used here. */
function evaluate(expression, github) {
  const read = (value, [key, ...rest]) =>
    key === undefined || value == null
      ? value ?? null
      : key === "*"
      ? value.map((item) => read(item, rest))
      : read(value[key], rest)
  const contains = (list, item) => (list ?? []).includes(item)
  const source = expression.replace(
    /github((?:\.[\w*]+)+)/g,
    (_, path) => `read(github, ${JSON.stringify(path.slice(1).split("."))})`,
  )
  return new Function("github", "read", "contains", `return ${source}`)(github, read, contains)
}

const pullRequest = (state) => ({
  event_name: "pull_request",
  event: { pull_request: { draft: false, labels: [], ...state } },
})
const push = { event_name: "push", event: {} }
const manualRun = { event_name: "workflow_dispatch", event: {} }

let root, env
before(() => {
  root = mkdtempSync(join(tmpdir(), "assert-oxide-pin-"))
  mkdirSync(join(root, "bin"))
  writeFileSync(join(root, "bin/gh"), `#!/usr/bin/env node\n(${gh})(${JSON.stringify(history)})\n`)
  chmodSync(join(root, "bin/gh"), 0o755)
  env = {
    PATH: `${join(root, "bin")}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  }
})
after(() => rmSync(root, { recursive: true, force: true }))

/**
 * The script's run for `event` in the workflow's checkout of GitHub's merge of a pull request's
 * head into its base. `fork`, `base` and `head` are the pins where the branch left the base and
 * at each tip; a commit with none has no `vendor/oxide`.
 */
function check(event, { fork, base, head }, overrides) {
  const origin = mkdtempSync(join(root, "wallet-"))
  const git = (...args) => execFileSync("git", args, { cwd: origin, env, stdio: "pipe" })
  const commit = (pin) => {
    if (pin) git("update-index", "--add", "--cacheinfo", `160000,${sha(pin)},vendor/oxide`)
    git("commit", "--quiet", "--allow-empty", "--message", `pin ${pin}`)
  }
  git("init", "--quiet", "--initial-branch", "base")
  git("config", "user.name", "fixture")
  git("config", "user.email", "fixture@example.invalid")
  commit(fork)
  git("checkout", "--quiet", "-b", "head")
  commit(head)
  git("checkout", "--quiet", "base")
  commit(base)
  git("checkout", "--quiet", "--detach")
  git("merge", "--quiet", "--no-ff", "--message", "merge", "head")
  const checkout = `${origin}-checkout`
  git("clone", "--quiet", "--depth", fetchDepth, `file://${origin}`, checkout)
  const { status, stdout } = spawnSync("bash", [join(scripts, "assert-oxide-pin-on-main.sh")], {
    cwd: checkout,
    encoding: "utf8",
    env: { ...env, PIN_BASE: evaluate(pinBase, event), ...overrides },
  })
  return { status, stdout: named(stdout) }
}

for (const [name, branches] of [
  [
    "the base's pin, on a branch that never moved it while the base did",
    { fork: "a2", base: "a3", head: "a2" },
  ],
  ["a pin ahead of the base's", { fork: "a2", base: "a2", head: "a3" }],
  ["a pin where the base has none", { head: "a2" }],
])
  test(`a pull request passes with ${name}`, () => {
    const result = check(pullRequest(), branches)
    assert.equal(result.status, 0, result.stdout)
    assert.doesNotMatch(result.stdout, /::error::/)
  })

// Each failure names the pin, the commits it leaves out, the base's pin and how the two relate.
for (const [name, branches, overrides, said] of [
  [
    "a pin behind the base's",
    { fork: "a3", base: "a3", head: "a2" },
    {},
    [/^::error::.*\ba2\b.*\b1 commit.*\ba3\b.*\bbehind\b/m, /^ +git .* checkout a3$/m],
  ],
  [
    "a pin on main that lacks commits of the base's",
    { fork: "a3", base: "a3", head: "b1" },
    {},
    [/^::error::.*\bb1\b.*\b2 commit.*\ba3\b.*\bdiverged\b/m],
  ],
  [
    "a base whose pin oxide does not have",
    { fork: "d1", base: "d1", head: "a2" },
    {},
    [/^::error::.*\bd1\.\.\.a2\b/m],
  ],
  [
    "a checkout that lacks the base commit",
    { fork: "a2", base: "a2", head: "a3" },
    { PIN_BASE: "HEAD~2" },
    [/^::error::.*\bHEAD~2/m],
  ],
])
  test(`a pull request fails with ${name}`, () => {
    const result = check(pullRequest(), branches, overrides)
    assert.equal(result.status, 1, result.stdout)
    for (const fact of said) assert.match(result.stdout, fact)
  })

for (const [name, event] of [
  ["a push", push],
  ["a manual run", manualRun],
])
  test(`${name} is held to oxide main alone, as before`, () => {
    // The commit's pin is behind its first parent's, which fails a pull request.
    const result = check(event, { fork: "a3", base: "a3", head: "a2" })
    assert.equal(result.status, 0, result.stdout)
    assert.equal(
      result.stdout,
      "vendor/oxide pin: a2\nOK — pin is on main (compare status: behind)\n",
    )
  })

for (const [name, branches, overrides, said] of [
  ["a pin oxide main lacks", { fork: "a3", base: "a3", head: "c1" }, {}, /^::error::.*\bc1\b/m],
  [
    "an oxide the token cannot read",
    { fork: "a3", base: "a3", head: "a3" },
    { OXIDE_REPO: "aztec-labs-eng/unreadable" },
    /^::error::.*aztec-labs-eng\/unreadable\b/m,
  ],
])
  test(`a push fails with ${name}, as before`, () => {
    const result = check(push, branches, overrides)
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stdout, said)
  })

for (const [name, event, runs] of [
  ["a pull request ready for review", pullRequest(), true],
  ["a draft", pullRequest({ draft: true }), false],
  [
    "a pull request labeled pin-pre-merge",
    pullRequest({ labels: [{ name: "preview-prod" }, { name: "pin-pre-merge" }] }),
    false,
  ],
  ["a push", push, true],
  ["a manual run", manualRun, true],
])
  test(`the workflow ${runs ? "runs" : "skips"} the check for ${name}`, () => {
    assert.equal(Boolean(evaluate(jobIf, event)), runs)
  })
