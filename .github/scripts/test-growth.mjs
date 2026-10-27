// Reports a PR's test growth per package and warns, or fails, when it exceeds the budget in
// .github/test-ratchets.json without a waiver.
//
// Usage: node .github/scripts/test-growth.mjs <base> <head>
import { appendFileSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import {
  annotate,
  countCases,
  git,
  packageFor,
  testKind,
  workspacePackages,
} from "./test-files.mjs"

/** A `git diff -U0` as [{ path, status, added, removed }], keeping test files only. */
export const parseDiff = (text) => {
  const files = []
  let file = null
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const path = line.slice(line.indexOf(" b/") + 3)
      file =
        testKind(path) && !path.startsWith("vendor/")
          ? { path, status: "M", added: [], removed: [] }
          : null
      if (file) files.push(file)
    } else if (!file) {
      continue
    } else if (line.startsWith("new file mode")) {
      file.status = "A"
    } else if (line.startsWith("deleted file mode")) {
      file.status = "D"
    } else if (line.startsWith("+++") || line.startsWith("---")) {
      continue
    } else if (line.startsWith("+")) {
      file.added.push(line.slice(1))
    } else if (line.startsWith("-")) {
      file.removed.push(line.slice(1))
    }
  }
  return files
}

const emptyRow = () => ({
  added: 0,
  changed: 0,
  deleted: 0,
  linesAdded: 0,
  linesRemoved: 0,
  casesAdded: 0,
  casesRemoved: 0,
})

export const summarize = (files, packages) => {
  const rows = new Map()
  const total = { ...emptyRow(), newE2eSpecs: 0, newSandboxFiles: 0 }
  for (const f of files) {
    const name = packageFor(f.path, packages)?.name ?? "(repository root)"
    if (!rows.has(name)) rows.set(name, emptyRow())
    const delta = {
      added: f.status === "A" ? 1 : 0,
      changed: f.status === "M" ? 1 : 0,
      deleted: f.status === "D" ? 1 : 0,
      linesAdded: f.added.length,
      linesRemoved: f.removed.length,
      casesAdded: countCases(f.added),
      casesRemoved: countCases(f.removed),
    }
    for (const row of [rows.get(name), total])
      for (const k of Object.keys(delta)) row[k] += delta[k]
    if (f.status === "A" && testKind(f.path) === "e2e") total.newE2eSpecs++
    if (f.status === "A" && testKind(f.path) === "sandbox") total.newSandboxFiles++
  }
  return { rows: [...rows].sort(([a], [b]) => a.localeCompare(b)), total }
}

/** The budget lines a PR exceeds, and whether its label and body waive them. */
export const evaluate = (total, config, pr = {}) => {
  const { budget } = config
  const measured = {
    netTestLines: total.linesAdded - total.linesRemoved,
    netTestCases: total.casesAdded - total.casesRemoved,
    newE2eSpecs: total.newE2eSpecs,
    newSandboxFiles: total.newSandboxFiles,
  }
  const over = Object.keys(budget)
    .filter((k) => measured[k] > budget[k])
    .map((k) => `${k} ${measured[k]} > ${budget[k]}`)
  const reason = (pr.body ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.startsWith(config.waiverPrefix) && l.length > config.waiverPrefix.length)
  const waived =
    over.length > 0 && (pr.labels ?? []).includes(config.waiverLabel) && Boolean(reason)
  return {
    measured,
    over,
    waived,
    reason: waived ? reason.slice(config.waiverPrefix.length).trim() : null,
  }
}

export const renderSummary = ({ rows, total }, result, config) => {
  const cells = (r) =>
    `${r.added} | ${r.changed} | ${r.deleted} | +${r.linesAdded} / -${r.linesRemoved} | +${r.casesAdded} / -${r.casesRemoved}`
  const lines = [
    "## Test growth",
    "",
    "| Package | Files added | Files changed | Files deleted | Lines | Cases (approx.) |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map(([name, r]) => `| ${name} | ${cells(r)} |`),
    `| **Total** | ${cells(total)} |`,
    "",
    `New E2E specs: ${total.newE2eSpecs}. New sandbox files: ${total.newSandboxFiles}.`,
    "",
    "| Budget | Measured | Limit |",
    "| --- | ---: | ---: |",
    ...Object.keys(config.budget).map(
      (k) => `| ${k} | ${result.measured[k]} | ${config.budget[k]} |`,
    ),
    "",
  ]
  if (result.over.length === 0) lines.push("Within budget.")
  else if (result.waived) lines.push(`Over budget, waived: ${result.reason}`)
  else
    lines.push(
      `Over budget: ${result.over.join(", ")}. To waive, add the \`${
        config.waiverLabel
      }\` label and a line \`${config.waiverPrefix} <reason>\` to the PR body.`,
    )
  return lines.join("\n") + "\n"
}

/** Live labels and body, so a re-run sees a label added after the push. */
const readPr = async () => {
  const path = process.env.GITHUB_EVENT_PATH
  const event = path ? JSON.parse(readFileSync(path, "utf8")) : {}
  let pr = event.pull_request
  if (!pr) return {}
  if (process.env.GITHUB_TOKEN) {
    const res = await fetch(
      `${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${
        process.env.GITHUB_REPOSITORY
      }/pulls/${pr.number}`,
      {
        headers: {
          authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
          accept: "application/vnd.github+json",
        },
      },
    )
    if (res.ok) pr = await res.json()
  }
  return { body: pr.body ?? "", labels: (pr.labels ?? []).map((l) => l.name) }
}

const main = async () => {
  const [base = "origin/next", head = "HEAD"] = process.argv.slice(2)
  const root = fileURLToPath(new URL("../../", import.meta.url))
  const config = JSON.parse(readFileSync(`${root}.github/test-ratchets.json`, "utf8")).growth
  const files = parseDiff(git(["diff", "--no-renames", "-U0", base, head], root))
  const summary = summarize(files, workspacePackages(root))
  const result = evaluate(summary.total, config, await readPr())
  const markdown = renderSummary(summary, result, config)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown)
  else console.log(markdown)
  if (result.over.length === 0 || result.waived) return
  const level = config.mode === "fail" ? "error" : "warning"
  annotate(
    level,
    `Test growth over budget: ${result.over.join(", ")}. Add the ${
      config.waiverLabel
    } label and a "${config.waiverPrefix} <reason>" line to the PR body.`,
    { title: "Test growth" },
  )
  if (config.mode === "fail") process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
