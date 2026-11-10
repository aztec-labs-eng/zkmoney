#!/usr/bin/env node
/**
 * Tells a person in #obsidion-ci that LabsBox is deflaking their merged flaky-test PR. The person is
 * the PR's author, the assignee of an issue it links, or whoever merged it. The ping replies in the
 * thread of LabsBox's card for the PR, which LabsBox posts when the session starts.
 */

import { pathToFileURL } from "node:url"
import { setTimeout as sleep } from "node:timers/promises"
import { linear, people, postToCiChannel, recentCiMessages } from "./ci-linear.mjs"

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

/** How many more times the ping reads the channel for the card, 10 seconds apart. */
const CARD_RETRIES = 6

/**
 * LabsBox's card for the PR: a top-level message posted at or after `since` (Unix seconds) whose text
 * holds the "Deflaking <pr url|" header from LabsBox's deflake trigger.
 */
const cardFor = (messages, prUrl, since) =>
  messages.find(
    (message) =>
      (!message.thread_ts || message.thread_ts === message.ts) &&
      Number(message.ts) >= since &&
      message.text?.includes(`Deflaking <${prUrl}|`),
  )

export async function ping(env, slack, wait) {
  const team = people()
  const person = team[env.PR_AUTHOR] ?? (await assignee(env, team)) ?? team[env.PR_MERGER]
  const who = person ? `<@${person.slack}>` : slackEscape(env.PR_MERGER)
  const since = Date.parse(env.PR_MERGED_AT) / 1000 - 5
  try {
    for (let retry = 0; retry <= CARD_RETRIES; retry++) {
      if (retry > 0) await wait(10_000)
      const card = cardFor(await slack.recent(), env.PR_URL, since)
      if (card) return await slack.post(`${who}: LabsBox is deflaking this PR.`, card.ts)
    }
  } catch (error) {
    console.error(`ping-deflake: no thread reply: ${error}`)
  }
  await slack.post(
    `${who}: LabsBox should be deflaking ` +
      `<${env.PR_URL}|#${env.PR_NUMBER} ${slackEscape(env.PR_TITLE)}>, ` +
      "but this ping found no LabsBox thread for it.",
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const slack = {
    recent: () => recentCiMessages(process.env),
    post: (text, threadTs) => postToCiChannel(process.env, text, threadTs),
  }
  await ping(process.env, slack, sleep).catch((error) => {
    console.error(`ping-deflake: ${error}`)
    process.exitCode = 1
  })
}
