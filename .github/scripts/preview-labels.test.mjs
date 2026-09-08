import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const repo = "aztec-labs-eng/obsidion-wallet"
const workflow = (name) => readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8")
const asyncFunction = Object.getPrototypeOf(async function () {}).constructor

function expression(source, github) {
  const js = source.replaceAll("labels.*.name", "labels.map(label => label.name)")
  return new Function("github", "contains", "fromJSON", `return (${js})`)(
    github,
    (values, value) => values.includes(value),
    JSON.parse,
  )
}

function pr(labels, base = "next", extra = {}) {
  return {
    number: 42, state: "open", draft: true,
    labels: labels.map((name) => ({ name })),
    head: { sha: "head", repo: { full_name: repo } },
    base: { ref: base, sha: "base", repo: { full_name: repo } },
    ...extra,
  }
}

async function gate(source, full, overrides = {}) {
  const script = source.match(/          script: \|\n((?: {12}[^\n]*\n|\n)+)/)[1]
    .split("\n").map((line) => line.slice(12)).join("\n")
  const outputs = {}
  const context = {
    repo: { owner: "aztec-labs-eng", repo: "obsidion-wallet" },
    payload: {
      pull_request: { number: 42 },
      repository: { default_branch: "next" },
      workflow_run: { id: 12, event: "pull_request", conclusion: "success", head_sha: "head", pull_requests: [full], ...overrides },
    },
  }
  await new asyncFunction("github", "context", "core", "process", script)(
    { rest: { pulls: { get: async () => ({ data: full }) } } },
    context,
    { setOutput: (key, value) => outputs[key] = String(value), info: () => {} },
    { env: { HOST_ZONE: "staging.zk.money" } },
  )
  return outputs
}

for (const [app, stem, job] of [["wallet", "web-wallet", "guard"], ["campaign", "launch-campaign", "build"]]) {
  const ci = workflow(`ci-${stem}-preview`)
  const deploy = workflow(`deploy-${stem}-preview`)
  const cleanup = workflow(`cleanup-${stem}-preview`)
  const condition = ci.match(new RegExp(`  ${job}:\\n(?:    #[^\\n]*\\n)*    if: >-\\n([\\s\\S]*?)    runs-on:`))[1].trim()
  const cases = [
    [[], false], [["ui", "vercel-deploy"], false],
    [["preview-full"], true], [[`preview-${app}`], true],
    [[`preview-${app === "wallet" ? "campaign" : "wallet"}`], false],
    [["preview-wallet", "preview-campaign"], true],
    [["preview-full", `preview-${app}`], true],
  ]

  test(`${app}: builds and publishes only explicitly selected previews, for drafts and ready PRs`, async () => {
    for (const [labels, expected] of cases) {
      for (const draft of [true, false]) {
        const full = pr(labels, "next", { draft })
        const github = { repository: repo, event_name: "pull_request", event: { action: "synchronize", pull_request: full } }
        assert.equal(expression(condition, github), expected, JSON.stringify({ labels, draft }))
        assert.equal((await gate(deploy, full)).deploy, String(expected))
        assert.equal((await gate(cleanup, full)).remove, String(!expected))
      }
    }
  })

  test(`${app}: label transitions rebuild the surviving selection`, () => {
    for (const action of ["labeled", "unlabeled"]) {
      for (const label of ["preview-full", `preview-${app}`]) {
        assert.equal(expression(condition, {
          repository: repo, event_name: "pull_request",
          event: { action, label: { name: label }, pull_request: pr([`preview-${app}`]) },
        }), true)
      }
      assert.equal(expression(condition, {
        repository: repo, event_name: "pull_request",
        event: { action, label: { name: "unrelated" }, pull_request: pr(["preview-full"]) },
      }), false)
    }
  })

  test(`${app}: trigger accepts any changed files but only next and feature bases`, async () => {
    const trigger = ci.split("  pull_request:\n")[1].split("\npermissions:")[0]
    assert.match(trigger, /branches: \[next, "feature\/\*\*"\]/)
    assert.doesNotMatch(trigger, /paths:/)
    for (const base of ["next", "feature/onboarding", "feature/team/onboarding", "main", "fix/stack"] ) {
      const expected = base === "next" || base.startsWith("feature/")
      assert.equal((await gate(deploy, pr(["preview-full"], base))).deploy, String(expected))
      assert.equal((await gate(cleanup, pr(["preview-full"], base))).remove, String(!expected))
    }
  })

  test(`${app}: refuses forks, closed PRs, stale heads, and failed builds`, async () => {
    const fork = pr(["preview-full"], "next", { head: { sha: "head", repo: { full_name: "fork/wallet" } } })
    assert.equal(expression(condition, {
      repository: repo, event_name: "pull_request", event: { action: "synchronize", pull_request: fork },
    }), false)
    assert.equal((await gate(deploy, fork)).deploy, "false")
    assert.equal((await gate(deploy, pr(["preview-full"], "next", { state: "closed" }))).deploy, "false")
    assert.equal((await gate(deploy, pr(["preview-full"]), { head_sha: "old" })).deploy, "false")
    assert.equal((await gate(deploy, pr(["preview-full"]), { conclusion: "failure" })).deploy, "false")
  })

  test(`${app}: cleanup uses current labels and deletes closed previews`, async () => {
    assert.equal((await gate(cleanup, pr(["preview-full"]))).remove, "false")
    assert.equal((await gate(cleanup, pr([`preview-${app}`]))).remove, "false")
    assert.equal((await gate(cleanup, pr([]))).remove, "true")
    assert.equal((await gate(cleanup, pr(["preview-full"], "next", { state: "closed" }))).remove, "true")
  })
}
