import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { test } from "node:test"

const repo = "aztec-labs-eng/obsidion-wallet"
const workflow = (name) => readFileSync(new URL(`../workflows/${name}.yml`, import.meta.url), "utf8")
const asyncFunction = Object.getPrototypeOf(async function () {}).constructor

function expression(source, github, vars = {}) {
  const js = source.replaceAll("labels.*.name", "labels.map(label => label.name)")
  return new Function("github", "contains", "fromJSON", "format", "vars", `return (${js})`)(
    github,
    (values, value) => values.includes(value),
    JSON.parse,
    (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, index) => values[index]),
    vars,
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
    { env: { HOST_ZONE: "staging.zk.money", WALLET_HOST_ZONE: "staging.zk.money", CAMPAIGN_SITE_ORIGIN: "https://launch.staging.zk.money" } },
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

const previewVars = {
  WEB_WALLET_PREVIEW_HOST_ZONE: "staging.zk.money",
  LAUNCH_CAMPAIGN_PREVIEW_WALLET_URL: "https://wallet.staging.zk.money",
}

function runStep(source, name) {
  return source.split(`      - name: ${name}\n`)[1]
    .match(/        run: \|\n((?: {10}[^\n]*\n|\n)+)/)[1]
    .split("\n").map((line) => line.slice(10)).join("\n")
}

const campaignBuild = workflow("ci-launch-campaign-preview")
const walletBuild = workflow("ci-web-wallet-preview")
const walletExpression = campaignBuild.match(/      VITE_WALLET_URL: >-\n([\s\S]*?)      VITE_PASSKEY_RP_ID:/)[1]
  .trim().slice(3, -2).trim()

test("only preview-full pairs the build URLs and trusted publish destinations", async () => {
  for (const labels of [["preview-full"], ["preview-full", "preview-wallet"], ["preview-wallet", "preview-campaign"]]) {
    const full = pr(labels)
    const paired = labels.includes("preview-full")
    const expectedMode = paired ? "full" : "standalone"
    for (const source of [campaignBuild, walletBuild]) {
      const modeExpression = source.match(/PREVIEW_MODE: \$\{\{ (.*?) \}\}/)[1]
      assert.equal(expression(modeExpression, { event: { pull_request: full } }), expectedMode)
    }
    const walletUrl = expression(walletExpression, { event: { pull_request: full } }, previewVars)
    assert.equal(walletUrl, paired ? "https://wallet-pr-42.staging.zk.money" : previewVars.LAUNCH_CAMPAIGN_PREVIEW_WALLET_URL)
    const campaign = await gate(workflow("deploy-launch-campaign-preview"), full)
    const wallet = await gate(workflow("deploy-web-wallet-preview"), full)
    assert.equal(campaign.preview_mode, expectedMode)
    assert.equal(wallet.preview_mode, expectedMode)
    assert.equal(campaign.paired_wallet_url, paired ? walletUrl : undefined)
    assert.equal(wallet.campaign_url, paired ? "https://pr-42.launch.staging.zk.money" : undefined)
  }
})

test("wallet build clears the standalone campaign origin and requires configuration for a full preview", () => {
  const dir = mkdtempSync(join(tmpdir(), "preview-origin-"))
  try {
    for (const [mode, origin, expected] of [
      ["standalone", "", "VITE_CAMPAIGN_URL=\n"],
      ["full", "https://launch.staging.zk.money", "VITE_CAMPAIGN_URL=https://pr-42.launch.staging.zk.money\n"],
      ["full", "", null],
    ]) {
      const output = join(dir, "github-env")
      writeFileSync(output, "")
      const result = spawnSync("bash", ["-eo", "pipefail", "-c", runStep(walletBuild, "Resolve the paired campaign preview")], {
        env: { ...process.env, GITHUB_ENV: output, PREVIEW_MODE: mode, SITE_ORIGIN: origin, PR_NUMBER: "42" }, encoding: "utf8",
      })
      assert.equal(result.status === 0, expected !== null, result.stdout + result.stderr)
      if (expected) assert.ok(readFileSync(output, "utf8").includes(expected))
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

for (const [app, stem, step] of [
  ["wallet", "web-wallet", "Assert preview pairing"],
  ["campaign", "launch-campaign", "Assert the artifact was built for staging"],
]) {
  test(`${app}: publish rejects a changed pairing mode or missing paired URL before upload`, () => {
    const script = runStep(workflow(`deploy-${stem}-preview`), step)
    for (const [built, selected, hasPairedUrl, expected] of [
      ["full", "full", true, true], ["standalone", "standalone", false, true],
      ["full", "standalone", true, false], ["standalone", "full", true, false],
      ["full", "full", false, false], [null, "full", true, false],
    ]) {
      const dir = mkdtempSync(join(tmpdir(), "preview-artifact-"))
      try {
        const pkg = `packages/${stem === "web-wallet" ? "web-wallet" : "launch-campaign-web"}`
        const dist = join(dir, pkg, "dist")
        mkdirSync(join(dist, "assets"), { recursive: true })
        if (built !== null) writeFileSync(join(dist, "preview-mode.txt"), built + "\n")
        const pairedUrl = app === "wallet" ? "https://pr-42.launch.staging.zk.money" : "https://wallet-pr-42.staging.zk.money"
        writeFileSync(join(dist, "assets", "app.js"), [
          "https://launch.staging.zk.money", '"staging.zk.money"', "oxidestaging.eth",
          ...(hasPairedUrl ? [pairedUrl] : ["https://wallet.staging.zk.money"]),
        ].join("\n"))
        const result = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
          cwd: dir, encoding: "utf8",
          env: {
            ...process.env, PKG_DIR: pkg, PREVIEW_MODE: selected,
            CAMPAIGN_URL: pairedUrl, PAIRED_WALLET_URL: pairedUrl,
            VITE_SITE_ORIGIN: "https://launch.staging.zk.money", VITE_WALLET_URL: "https://wallet.staging.zk.money",
            VITE_PASSKEY_RP_ID: "staging.zk.money", VITE_ENS_DOMAIN: "oxidestaging.eth",
          },
        })
        assert.equal(result.status === 0, expected, JSON.stringify({ built, selected, hasPairedUrl }) + result.stdout + result.stderr)
        if (expected) assert.equal(existsSync(join(dist, "preview-mode.txt")), false)
      } finally { rmSync(dir, { recursive: true, force: true }) }
    }
  })
}
