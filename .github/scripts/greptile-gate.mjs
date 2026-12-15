#!/usr/bin/env node
/**
 * Sets the `greptile-gate` commit status on a PR's head. A ready PR passes when Greptile's latest
 * summary covers the head commit, scores it 5/5, and no Greptile review thread is open. Unless
 * ENFORCE is "true", the status is a success whose description carries the verdict.
 */

import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

const CONTEXT = "greptile-gate"
const BOT = /^greptile-apps(\[bot\])?$/
const SUMMARY_MARK = "<!-- greptile_summary -->"

/** Greptile's newest summary comment, by its last edit. */
export const latestSummary = (comments) =>
  comments
    .filter((c) => BOT.test(c.user.login) && c.body.includes(SUMMARY_MARK))
    .sort((a, b) => a.updated_at.localeCompare(b.updated_at))
    .at(-1)

/** A summary's score out of 5 and the commit it last reviewed. */
function parseSummary(body) {
  const score =
    body.match(/<!-- greptile_confidence_score:(\d) -->/)?.[1] ??
    body.match(/Confidence Score:\s*(\d)\s*\/\s*5/)?.[1]
  const sha = body.match(/Last reviewed commit:[^\n]*?\/commit\/([0-9a-f]{40})/)?.[1]
  return { score: score === undefined ? undefined : Number(score), sha }
}

/** { pass, description } for a PR, given what was read about it. */
export function verdict({ draft, headSha, headDate, summary, threads }) {
  if (draft) return { pass: true, description: "draft, not reviewed" }
  if (!summary) return { pass: false, description: "no Greptile summary" }
  const { score, sha } = parseSummary(summary.body)
  const problems = []
  if (sha !== headSha && !(summary.updated_at > headDate))
    problems.push(`summary reviewed ${sha ? sha.slice(0, 8) : "an older commit"}, not the head`)
  if (score !== 5) problems.push(`score ${score ?? "?"}/5`)
  const open = threads.filter(
    (t) => !t.isResolved && BOT.test(t.comments.nodes[0]?.author?.login ?? ""),
  ).length
  if (open) problems.push(`${open} open Greptile thread(s)`)
  return problems.length
    ? { pass: false, description: problems.join("; ") }
    : { pass: true, description: "5/5, head reviewed, no open threads" }
}

const gh = (...args) =>
  execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 64 << 20 })

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      isDraft
      headRefOid
      commits(last: 1) { nodes { commit { committedDate } } }
      reviewThreads(first: 100) {
        nodes { isResolved comments(first: 1) { nodes { author { login } } } }
      }
    }
  }
}`

/** Reads what the verdict needs about a PR. */
export function gather(repo, number) {
  const [owner, name] = repo.split("/")
  const pr = JSON.parse(
    gh(
      "graphql",
      "-f",
      `query=${QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${number}`,
    ),
  ).data.repository.pullRequest
  const comments = gh(
    "--paginate",
    "--jq",
    ".[] | {user: {login: .user.login}, body, updated_at}",
    `repos/${repo}/issues/${number}/comments?per_page=100`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  return {
    draft: pr.isDraft,
    headSha: pr.headRefOid,
    headDate: pr.commits.nodes[0].commit.committedDate,
    summary: latestSummary(comments),
    threads: pr.reviewThreads.nodes,
  }
}

/** The status GitHub shows: in report-only mode a success that names the verdict. */
export const status = ({ pass, description }, enforce) =>
  enforce || pass
    ? { state: pass ? "success" : "failure", description }
    : { state: "success", description: `report-only, would fail: ${description}`.slice(0, 140) }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: number, ENFORCE } = process.env
  const facts = gather(repo, number)
  const result = verdict(facts)
  const { state, description } = status(result, ENFORCE === "true")
  gh(
    "-X",
    "POST",
    `repos/${repo}/statuses/${facts.headSha}`,
    "-f",
    `state=${state}`,
    "-f",
    `context=${CONTEXT}`,
    "-f",
    `description=${description.slice(0, 140)}`,
  )
  const line = `### greptile-gate for #${number}: ${result.pass ? "pass" : "FAIL"}, ${
    result.description
  }\n`
  console.log(line)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line)
}
