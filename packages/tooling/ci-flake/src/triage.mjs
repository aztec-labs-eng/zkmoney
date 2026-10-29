import { createHash } from "node:crypto"
import { codeownersFor } from "./codeowners.mjs"

export const FLAKY_LABEL = "flaky-test"
export const DEFLAKE_LABEL = "deflake-wanted"
export const REQUESTED_LABEL = "deflake-requested"
export const DEFLAKE_WORKFLOW = "flake-deflake.yml"
const RERUN = "passed on re-run"
const EXCERPT_LINES = 25

export const testKey = (id) => createHash("sha256").update(id).digest("hex").slice(0, 16)
const marker = (key) => `<!-- ci-flake-test: ${key} -->`
const KEY = /<!-- ci-flake-test: (\w+) -->/
// One flake: the run and the attempt in which the test failed, and the test.
const occurrenceMarker = ({ run }, key) =>
  `<!-- ci-flake-occurrence: ${run.runId}/${run.runAttempt}/${key} -->`
const hasLabel = (issue, name) => issue.labels?.some((label) => (label.name ?? label) === name)

/**
 * The flaky tests that one completed run attempt shows: tests the report marks flaked or
 * tolerated, and tests that failed in an earlier attempt of the run whose unit passed in this one.
 */
export function flakyOccurrences(reports, attempt) {
  const current = reports.filter((report) => report.run.runAttempt === attempt)
  const passedUnits = new Set(
    current.flatMap((report) =>
      report.units
        .filter((unit) => ["passed", "flaked"].includes(unit.status))
        .map((unit) => unit.unit),
    ),
  )
  const occurrences = []
  for (const report of current)
    for (const test of report.tests)
      if (test.disposition === "flaked" || test.disposition === "tolerated")
        occurrences.push({
          test,
          run: report.run,
          artifact: report.artifact,
          reason: test.disposition,
        })
  const earlier = reports.filter((report) => report.run.runAttempt < attempt)
  for (const report of earlier)
    for (const test of report.tests)
      if (["failed", "unmatched"].includes(test.disposition) && passedUnits.has(test.suite))
        occurrences.push({ test, run: report.run, artifact: report.artifact, reason: RERUN })
  // One occurrence per test: a test whose earlier attempts all failed counts once.
  return [...new Map(occurrences.map((occurrence) => [occurrence.test.id, occurrence])).values()]
}

function ownersOf(test, codeowners) {
  if (test.pattern?.github?.length)
    return { owners: test.pattern.github, source: ".test_patterns.yml" }
  const owners = codeownersFor(codeowners, test.file)
  return { owners, source: owners.length ? "CODEOWNERS" : null }
}

const mention = (owners) => owners.map((owner) => `@${owner}`).join(" ")
const fence = (text) => `\`\`\`\n${text.replace(/```/g, "'''")}\n\`\`\``

function occurrenceComment(occurrence, key, owners) {
  const { test, run, artifact, reason } = occurrence
  const failed = test.attempts.find((attempt) => attempt.status === "failed")
  const where = run.url ? `[run ${run.runId} attempt ${run.runAttempt}](${run.url})` : "a local run"
  return [
    occurrenceMarker(occurrence, key),
    `${owners.length ? `${mention(owners)}: ` : ""}\`${test.id}\` flaked in ${where} (${reason}).`,
    run.headRef
      ? `Branch: \`${run.headRef}\`. Commit: ${run.sha}.`
      : `Ref: \`${run.ref}\`. Commit: ${run.sha}.`,
    failed?.excerpt
      ? `\n${fence(failed.excerpt.split("\n").slice(0, EXCERPT_LINES).join("\n"))}`
      : "",
    failed ? `\nLog: \`${failed.log}\` in the \`${artifact}\` artifact of the run.` : "",
  ]
    .filter(Boolean)
    .join("\n")
}

function issueBody({ test }, key, { owners, source }) {
  const entry = test.pattern
    ? `\`${test.pattern.regex}\`${test.pattern.expires ? `, expires ${test.pattern.expires}` : ""}`
    : "none"
  return `${marker(key)}
\`${
    test.id
  }\` is flaky. CI opened this issue from its flake report (\`packages/tooling/ci-flake\`) and adds a comment each time the test flakes.

- File: \`${test.file ?? "unknown"}\`
- Owners: ${
    owners.length
      ? `${mention(owners)} (from ${source})`
      : "none found in .test_patterns.yml or CODEOWNERS"
  }
- Quarantine entry: ${entry}

The \`${DEFLAKE_LABEL}\` label asks LabsBox for a deflake PR. Fix or remove the test before its quarantine entry expires.`
}

/** The GitHub writes for a run's flaky tests: one issue per test, and one comment per occurrence. */
export function planTriage(occurrences, openIssues, codeowners) {
  return occurrences.map((occurrence) => {
    const key = testKey(occurrence.test.id)
    const owners = ownersOf(occurrence.test, codeowners)
    const comment = occurrenceComment(occurrence, key, owners.owners)
    const marked = occurrenceMarker(occurrence, key)
    const issue = issuesFor(openIssues, key)[0]
    if (issue) return { kind: "comment", key, issue: issue.number, comment, marker: marked }
    return {
      kind: "create",
      key,
      title: `Flaky test: ${occurrence.test.id}`.slice(0, 250),
      body: issueBody(occurrence, key, owners),
      labels: [FLAKY_LABEL, DEFLAKE_LABEL],
      // A team cannot be an assignee; the issue still mentions it.
      assignees: owners.owners.filter((owner) => !owner.includes("/")),
      comment,
      marker: marked,
    }
  })
}

const issuesFor = (issues, key) =>
  issues.filter((issue) => issue.body?.includes(marker(key))).sort((a, b) => a.number - b.number)

/**
 * Two triage runs can each open an issue for one test. Every run closes all but the lowest-numbered
 * open issue per test, so the duplicates converge on one.
 */
async function closeDuplicates(github, issues) {
  const closed = new Set()
  const keys = new Set(issues.map((issue) => KEY.exec(issue.body ?? "")?.[1]).filter(Boolean))
  for (const key of keys) {
    const [keep, ...extra] = issuesFor(issues, key)
    for (const duplicate of extra) {
      await github.close(duplicate.number, `Duplicate of #${keep.number}.`)
      closed.add(duplicate.number)
      console.log(`Closed #${duplicate.number} as a duplicate of #${keep.number}`)
    }
  }
  return closed
}

/**
 * Writes the plan to GitHub, then asks LabsBox to deflake every issue still waiting for a request.
 * Each step can repeat: a comment carries its occurrence's marker, and the request label is added
 * only after the dispatch succeeds.
 */
export async function applyTriage({ reports, attempt, github, codeowners, deflakeRef }) {
  const plan = planTriage(
    flakyOccurrences(reports, attempt),
    await github.openIssues(FLAKY_LABEL),
    codeowners,
  )
  for (const action of plan) {
    const issue =
      action.kind === "create" ? (await github.createIssue(action)).number : action.issue
    if ((await github.comments(issue)).some((comment) => comment.body?.includes(action.marker))) {
      console.log(`#${issue} already records ${action.marker}`)
      continue
    }
    await github.comment(issue, action.comment)
    console.log(`${action.kind === "create" ? "Opened" : "Updated"} #${issue} for ${action.key}`)
  }
  const open = await github.openIssues(FLAKY_LABEL)
  const closed = await closeDuplicates(github, open)
  const pending = open
    .filter((issue) => !closed.has(issue.number))
    .filter((issue) => hasLabel(issue, DEFLAKE_LABEL) && !hasLabel(issue, REQUESTED_LABEL))
    .map((issue) => issue.number)
    .sort((a, b) => a - b)
  if (pending.length && deflakeRef) {
    await github.dispatch(DEFLAKE_WORKFLOW, deflakeRef, { issues: pending.join(",") })
    for (const issue of pending) await github.addLabels(issue, [REQUESTED_LABEL])
    console.log(`Requested a deflake session for ${pending.map((n) => `#${n}`).join(", ")}`)
  }
  return { plan, pending }
}
