#!/usr/bin/env node
/**
 * Files each test that failed on main in Linear, assigned to the person responsible for the
 * commit's PR, and pings them in #obsidion-ci (internal-docs/conventions/test-all.md#flaky-tests). ci3.yml
 * runs one main run at a time, so two filers never race. It fails the job when it cannot file or
 * ping, so a broken filer shows.
 */

import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { TEAM_ID, linear, postToCiChannel, responsible, slackEscape } from "./ci-linear.mjs"

const LABEL = "test-failure"
const OPEN = {
  state: { type: { nin: ["completed", "canceled", "duplicate"] } },
  team: { id: { eq: TEAM_ID } },
}

/** The key at the end of a command's issue, which each later failure finds it by. */
export const marker = (cmd) =>
  `ci-test:${createHash("sha256").update(cmd).digest("hex").slice(0, 16)}`

/** The test file a command names, which a person's issue about the test names too. */
export const testFile = (cmd) =>
  cmd.match(/[^\s/:]+\.(?:test|spec|e2e|browser)\.[cm]?[jt]sx?\b/)?.[0]

/** Whether text names file itself, not a longer file name that ends with it. */
export const namesFile = (text, file) =>
  new RegExp(`(?:^|[^\\w.-])${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(text ?? "")

/**
 * Command -> log, for the tests that failed in the attempt that started at `since`. ci3 posts a
 * status only when a test fails, so an earlier attempt's failure stays the latest status of its
 * context. ci3's own ci/<job> statuses name no test command.
 */
export const failedTests = (statuses, since) =>
  new Map(
    statuses
      .filter(
        (s) =>
          s.state === "failure" &&
          s.context.startsWith("ci/") &&
          s.context.includes("scripts/run_test.sh") &&
          s.created_at >= since,
      )
      .map((s) => [s.context.slice(3), s.target_url ?? "none"]),
  )

/**
 * The #obsidion-ci post for the failures filed: { issue: { title, url }, log, seeAlso, assigned }.
 * The title names the test, so the post does not repeat the command. One failure's log goes on the
 * first line, and several failures each keep their log on their own line.
 */
export const failurePost = (who, sha, run, filed) => {
  const logLink = (log) => (log.startsWith("http") ? ` See failure in <${log}|CI log>.` : "")
  const single = filed.length === 1
  return (
    `${who}: ${filed.length} test(s) <${run}|failed on main at ${sha.slice(0, 10)}>.` +
    `${single ? logLink(filed[0].log) : ""} LabsBox is looking into it.\n` +
    filed
      .map(({ issue, log, seeAlso, assigned }) => {
        const related = seeAlso.length ? ` See also ${seeAlso.join(", ")}.` : ""
        return (
          `• ${assigned ? "Issue assigned to you" : "Issue"}: ` +
          `<${issue.url}|${slackEscape(issue.title)}>.` +
          `${single ? "" : logLink(log)}${related}`
        )
      })
      .join("\n")
  )
}

const gh = (...args) => JSON.parse(execFileSync("gh", ["api", ...args], { encoding: "utf8" }))

const human = (login) => (login?.endsWith("[bot]") ? undefined : login)

async function fileFailures(env) {
  const { GITHUB_REPOSITORY: repo, COMMIT_HASH: sha, RUN_ID: runId } = env
  const { run_started_at: since, html_url: run } = gh(`repos/${repo}/actions/runs/${runId}`)
  const statuses = []
  for (let page = 1; statuses.length === (page - 1) * 100; page++) {
    statuses.push(...gh(`repos/${repo}/commits/${sha}/status?per_page=100&page=${page}`).statuses)
  }
  const failures = failedTests(statuses, since)
  if (!failures.size) return console.log("file-main-failures: no test failed")

  const author = human(gh(`repos/${repo}/commits/${sha}`).author?.login)
  // The commit's PR list leaves out merged_by.
  const number = gh(`repos/${repo}/commits/${sha}/pulls`)[0]?.number
  const pr = number ? gh(`repos/${repo}/pulls/${number}`) : {}
  const merger = human(pr.merged_by?.login)
  const query = linear(env)
  const person = (await responsible(query, { author, body: pr.body, merger })) ?? {}
  const { issueLabels } = await query(
    "query($f: IssueLabelFilter) { issueLabels(filter: $f) { nodes { id } } }",
    { f: { team: { id: { eq: TEAM_ID } }, name: { eq: LABEL } } },
  )
  const filed = []
  for (const [cmd, log] of failures) {
    const occurrence = `Run: ${run}\nCommit: ${sha}\nLog: ${log}`
    const { issues } = await query(
      "query($f: IssueFilter) { issues(filter: $f, first: 1) { nodes { id identifier } } }",
      { f: { ...OPEN, description: { contains: marker(cmd) } } },
    )
    if (issues.nodes[0]) {
      await query("mutation($i: CommentCreateInput!) { commentCreate(input: $i) { success } }", {
        i: { issueId: issues.nodes[0].id, body: `Failed on main.\n\n${occurrence}` },
      })
      console.log(`${issues.nodes[0].identifier}: ${cmd}`)
      continue
    }
    const file = testFile(cmd)
    // A failed search must not stop the failure from being filed.
    const related = file
      ? await query(
          "query($f: IssueFilter) { issues(filter: $f, first: 20) { nodes { id identifier title description } } }",
          {
            f: {
              ...OPEN,
              or: [
                { title: { containsIgnoreCase: file } },
                { description: { containsIgnoreCase: file } },
              ],
            },
          },
        ).then(
          ({ issues }) =>
            issues.nodes
              .filter((other) => namesFile(`${other.title}\n${other.description}`, file))
              .slice(0, 5),
          (error) => {
            console.error(`file-main-failures: could not search for ${file}: ${error}`)
            return []
          },
        )
      : []
    const { issueCreate } = await query(
      "mutation($i: IssueCreateInput!) { issueCreate(input: $i) { issue { id identifier title url } } }",
      {
        i: {
          teamId: TEAM_ID,
          title: `Test failed on main: ${cmd.slice(-200)}`,
          description:
            `This test failed on main.\n\n\`\`\`\n${cmd}\n\`\`\`\n\n${occurrence}\n\n` +
            "Rerun it from the repository root with the command above. " +
            `Each later failure on main adds a comment.\n\n\`${marker(cmd)}\``,
          labelIds: issueLabels.nodes.map((label) => label.id),
        },
      },
    )
    const issue = issueCreate.issue
    console.log(`${issue.identifier}: ${cmd}`)
    // A refused assignment must not stop the other failures from being filed.
    const assigned =
      !!person.linear &&
      (await query(
        "mutation($id: String!, $i: IssueUpdateInput!) " +
          "{ issueUpdate(id: $id, input: $i) { success } }",
        {
          id: issue.id,
          i: { assigneeId: person.linear },
        },
      ).then(
        () => true,
        (error) => {
          console.error(`file-main-failures: could not assign ${issue.url}: ${error}`)
          return false
        },
      ))
    for (const other of related) {
      await query(
        "mutation($i: IssueRelationCreateInput!) { issueRelationCreate(input: $i) { success } }",
        { i: { issueId: issue.id, relatedIssueId: other.id, type: "related" } },
      ).catch((error) =>
        console.error(`file-main-failures: could not relate ${other.identifier}: ${error}`),
      )
    }
    filed.push({ issue, log, seeAlso: related.map((other) => other.identifier), assigned })
  }
  if (!filed.length) return

  const name = author ?? merger
  const who = person.slack
    ? `<@${person.slack}>`
    : name
      ? `${name} (not in .github/ci-people.json)`
      : "No one found"
  const text = failurePost(who, sha, run, filed)
  if (!env.SLACK_BOT_TOKEN) return console.log(`slack (no token): ${text}`)
  await postToCiChannel(env, text)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await fileFailures(process.env).catch((error) => {
    console.error(`file-main-failures: could not file the failures: ${error.stderr ?? error}`)
    process.exitCode = 1
  })
}
