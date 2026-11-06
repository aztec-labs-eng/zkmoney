#!/usr/bin/env node
/**
 * Tells a person in #obsidion-ci that LabsBox is deflaking their merged flaky-test PR. The person is
 * the PR's author, the assignee of an issue it links, or whoever merged it.
 */

import { pathToFileURL } from "node:url"
import { linear, people } from "./ci-linear.mjs"

const CHANNEL = "C0CFDNFTTEE" // #obsidion-ci

/** The ZKM issues a PR body links. */
export const linkedIssues = (body) => [
  ...new Set(
    [
      ...(body ?? "").matchAll(
        /\b(?:part of|fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+(ZKM-\d+)\b/gi,
      ),
    ].map((match) => match[1].toUpperCase()),
  ),
]

const slackEscape = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

async function assignee(env, team) {
  const query = linear(env)
  for (const identifier of linkedIssues(env.PR_BODY)) {
    const data = await query("query($id: String!) { issue(id: $id) { assignee { id } } }", {
      id: identifier,
    }).catch((error) => console.error(`ping-deflake: skipped ${identifier}: ${error}`))
    const id = data?.issue?.assignee?.id
    const person = id && Object.values(team).find((p) => p.linear === id)
    if (person) return person
  }
}

async function ping(env) {
  const team = people()
  const person = team[env.PR_AUTHOR] ?? (await assignee(env, team)) ?? team[env.PR_MERGER]
  const who = person ? `<@${person.slack}>` : slackEscape(env.PR_MERGER)
  const text =
    `${who}: LabsBox is deflaking <${env.PR_URL}|#${env.PR_NUMBER} ${slackEscape(env.PR_TITLE)}>. ` +
    "Follow its thread in this channel."
  const response = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.SLACK_BOT_TOKEN}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ channel: CHANNEL, text }),
    signal: AbortSignal.timeout(20_000),
  })
  const reply = await response.json()
  if (!reply.ok) throw new Error(`slack: ${reply.error}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await ping(process.env).catch((error) => {
    console.error(`ping-deflake: ${error}`)
    process.exitCode = 1
  })
}
