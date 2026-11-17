// Run: node --test .github/scripts/assert-oxide-pin-on-main.test.mjs
// The script runs in a throwaway wallet repository, checked out as ci-oxide-pin.yml checks it out, with
// `gh` replaced by a stub that answers oxide's compare API from the history below.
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

// Oxide's commits, each with its parents. `a4` is main's tip and merges the side branch `b1`, so `b1` is on
// main while neither it nor `a3` holds the other. `c1` is a branch main has not merged.
const history = { a1: [], a2: ["a1"], a3: ["a2"], b1: ["a1"], a4: ["a3", "b1"], c1: ["a3"] }
// A commit's name stands for its SHA in what the script prints.
const sha = (commit) => commit.padEnd(40, "0")
const named = (output) => output.replace(/\b([a-d]\d)0{38}\b/g, "$1")

/** `gh api repos/aztec-labs-eng/oxide/compare/<base>...<head> --jq <filter>`, answered from `history`. */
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
    if (!seen.has(commit)) history[commit].forEach((parent) => reach(parent, seen.add(commit)))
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

/** What a workflow expression is for one event, for the operators and `contains` this workflow uses. */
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
 * The script's run for `event` in the workflow's checkout of GitHub's merge of a pull request's head into its base.
 * `fork`, `base` and `head` are the pins where the branch left the base and at each tip.
 */
function check(event, { fork, base, head }, overrides) {
  const origin = mkdtempSync(join(root, "wallet-"))
  const git = (...args) => execFileSync("git", args, { cwd: origin, env, stdio: "pipe" })
  const commit = (pin) => {
    git("update-index", "--add", "--cacheinfo", `160000,${sha(pin)},vendor/oxide`)
    git("commit", "--quiet", "--allow-empty", "--message", pin)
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

for (const [name, branches, verdict] of [
  [
    "the base's pin, on a branch that never moved it while the base did",
    { fork: "a2", base: "a3", head: "a2" },
    "OK — pin is the base's pin",
  ],
  [
    "a pin ahead of the base's",
    { fork: "a2", base: "a2", head: "a3" },
    "OK — pin is 1 commit(s) ahead of the base's pin",
  ],
])
  test(`a pull request passes with ${name}`, () => {
    const result = check(pullRequest(), branches)
    assert.equal(result.status, 0, result.stdout)
    assert.ok(result.stdout.endsWith(`${verdict}\n`), result.stdout)
  })

for (const [name, branches, lines] of [
  [
    "a pin behind the base's",
    { fork: "a3", base: "a3", head: "a2" },
    [
      "::error::vendor/oxide pin a2 leaves out 1 commit(s) that the base's pin a3 has (status: behind).",
      "      git -C vendor/oxide checkout a3",
      "  * If the pin must go back, say why in the pull request description. This",
    ],
  ],
  [
    "a pin on main that lacks commits of the base's",
    { fork: "a3", base: "a3", head: "b1" },
    [
      "::error::vendor/oxide pin b1 leaves out 2 commit(s) that the base's pin a3 has (status: diverged).",
    ],
  ],
  [
    "a pin oxide main lacks",
    { fork: "a3", base: "a3", head: "c1" },
    [
      "::error::vendor/oxide pin c1 is not on aztec-labs-eng/oxide@main (status: diverged).",
      "    merge. Add the 'pin-pre-merge' label to record that and unblock,",
    ],
  ],
  [
    "a base whose pin oxide does not have",
    { fork: "d1", base: "d1", head: "a2" },
    ["::error::could not compare d1...a2 on aztec-labs-eng/oxide (status: unreachable)."],
  ],
])
  test(`a pull request fails with ${name}`, () => {
    const result = check(pullRequest(), branches)
    assert.equal(result.status, 1, result.stdout)
    for (const line of lines) assert.ok(result.stdout.split("\n").includes(line), result.stdout)
  })

test("a pull request fails when its checkout lacks the base commit", () => {
  const result = check(
    pullRequest(),
    { fork: "a2", base: "a2", head: "a3" },
    { PIN_BASE: "HEAD~2" },
  )
  assert.equal(result.status, 1, result.stdout)
  assert.match(result.stdout, /^::error::base commit HEAD~2 is not in this clone/m)
})

test("a push is held to oxide main alone, as before", () => {
  // The pushed commit's pin is behind its first parent's, which fails a pull request.
  const result = check(push, { fork: "a3", base: "a3", head: "a2" })
  assert.equal(result.status, 0, result.stdout)
  assert.equal(
    result.stdout,
    "vendor/oxide pin: a2\nOK — pin is on main (compare status: behind)\n",
  )
})

for (const [name, branches, overrides, error] of [
  [
    "a pin oxide main lacks",
    { fork: "a3", base: "a3", head: "c1" },
    {},
    "::error::vendor/oxide pin c1 is not on aztec-labs-eng/oxide@main (status: diverged).",
  ],
  [
    "an oxide the token cannot read",
    { fork: "a3", base: "a3", head: "a3" },
    { OXIDE_REPO: "aztec-labs-eng/unreadable" },
    "::error::could not read aztec-labs-eng/unreadable — the token needs read access to it.",
  ],
])
  test(`a push fails with ${name}, as before`, () => {
    const result = check(push, branches, overrides)
    assert.equal(result.status, 1, result.stdout)
    assert.ok(result.stdout.split("\n").includes(error), result.stdout)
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
])
  test(`the workflow ${runs ? "runs" : "skips"} the check for ${name}`, () => {
    assert.equal(Boolean(evaluate(jobIf, event)), runs)
  })
