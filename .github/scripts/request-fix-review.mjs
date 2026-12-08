#!/usr/bin/env node
/**
 * Requests a review of a LabsBox PR from the assignees of the Linear issues it fixes. If GitHub
 * refuses the request, a PR comment mentions them instead. It never fails the job.
 */

import { execFileSync } from "node:child_process"
import { pathToFileURL } from "node:url"
import { linear, people } from "./ci-linear.mjs"

const MARKER = "<!-- request-fix-review -->"

/** The issues a PR body fixes, by the magic words Linear's GitHub integration reads. */
export const fixedIssues = (body) => [
  ...new Set(
    [
      ...(body ?? "").matchAll(
        /\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?|complete[sd]?)\s+(?:https:\/\/linear\.app\/[\w-]+\/issue\/)?(ZKM-\d+)\b/gi,
      ),
    ].map((match) => match[1].toUpperCase()),
  ),
]

const gh = (...args) => execFileSync("gh", ["api", ...args], { encoding: "utf8" })

async function request(env) {
  const { GITHUB_REPOSITORY: repo, PR_NUMBER: pr, PR_AUTHOR: author } = env
  const logins = Object.fromEntries(
    Object.entries(people()).map(([login, person]) => [person.linear, login]),
  )
  const query = linear(env)
  const names = new Set()
  for (const identifier of fixedIssues(env.PR_BODY)) {
    const data = await query("query($id: String!) { issue(id: $id) { assignee { id } } }", {
      id: identifier,
    }).catch((error) => console.error(`request-fix-review: skipped ${identifier}: ${error}`))
    const name = logins[data?.issue?.assignee?.id]
    if (name && name !== author) names.add(name)
  }
  if (!names.size)
    return console.log("request-fix-review: no fixed issue's assignee is in .github/ci-people.json")
  try {
    gh(
      "-X",
      "POST",
      `repos/${repo}/pulls/${pr}/requested_reviewers`,
      ...[...names].flatMap((n) => ["-f", `reviewers[]=${n}`]),
    )
    return console.log(`request-fix-review: requested ${[...names].join(", ")}`)
  } catch (error) {
    console.error(`request-fix-review: review request refused: ${error.stderr}`)
  }
  // Each event mentions only the assignees that no earlier fallback comment mentions.
  const mentioned = gh(
    "--paginate",
    "--jq",
    `.[] | select(.body | contains("${MARKER}")) | .body`,
    `repos/${repo}/issues/${pr}/comments`,
  )
  const unmentioned = [...names].filter(
    (n) => !mentioned.includes(`@${n}:`) && !mentioned.includes(`@${n} `),
  )
  if (!unmentioned.length) return
  const mentions = unmentioned.map((n) => `@${n}`).join(" ")
  gh(
    "-X",
    "POST",
    `repos/${repo}/issues/${pr}/comments`,
    "-f",
    `body=${mentions}: this LabsBox PR fixes your issue. Please review it.\n\n${MARKER}`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await request(process.env).catch((error) =>
    console.error(`request-fix-review: ${error.stderr ?? error}`),
  )
}
