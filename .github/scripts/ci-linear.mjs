// Linear as the LabsBox app (OAuth client credentials), the people CI tags, and #obsidion-ci.
import { readFileSync } from "node:fs"

export const TEAM_ID = "d5aa34a6-5eab-4ba1-ab99-c1c2165a1d35" // ZKM

const post = async (url, body, headers = {}) => {
  const response = await fetch(url, {
    method: "POST",
    body,
    headers,
    signal: AbortSignal.timeout(20_000),
  })
  return response.json()
}

/** A GraphQL query function that mints the app's token on its first call. */
export function linear(env) {
  let token
  return async (query, variables) => {
    token ??= (
      await post(
        "https://api.linear.app/oauth/token",
        new URLSearchParams({
          grant_type: "client_credentials",
          client_id: env.LINEAR_CLIENT_ID,
          client_secret: env.LINEAR_CLIENT_SECRET,
          scope: "read,write",
        }),
      )
    ).access_token
    const reply = await post(
      "https://api.linear.app/graphql",
      JSON.stringify({ query, variables }),
      {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
    )
    if (reply.errors?.length) throw new Error(`linear: ${reply.errors[0].message}`)
    return reply.data
  }
}

/** GitHub login -> { slack: member id, linear: user id }. */
export const people = () =>
  JSON.parse(readFileSync(new URL("../ci-people.json", import.meta.url), "utf8"))

/** The ZKM issues a PR body links. */
export const linkedIssues = (body) => [
  ...new Set(
    [
      ...(body ?? "").matchAll(
        /\b(?:part of|fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+(?:https:\/\/linear\.app\/[\w-]+\/issue\/)?(ZKM-\d+)\b/gi,
      ),
    ].map((match) => match[1].toUpperCase()),
  ),
]

/**
 * The person CI tags about a PR: its author, else the assignee of an issue its body links, else
 * whoever merged it. Undefined when none of them is in ci-people.json.
 */
export async function responsible(query, { author, body, merger }, team = people()) {
  if (team[author]) return team[author]
  for (const identifier of linkedIssues(body)) {
    const data = await query("query($id: String!) { issue(id: $id) { assignee { id } } }", {
      id: identifier,
    }).catch((error) => console.error(`responsible: skipped ${identifier}: ${error}`))
    const id = data?.issue?.assignee?.id
    const person = id && Object.values(team).find((p) => p.linear === id)
    if (person) return person
  }
  return team[merger]
}

/** Text with Slack's control characters escaped, for use inside a message or link label. */
export const slackEscape = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

/** Posts text to #obsidion-ci as the CI bot. */
export const postToCiChannel = (env, text, threadTs) =>
  postToChannel(env, "C0CFDNFTTEE", text, threadTs)

/**
 * Posts text to channel as the CI bot, in the thread of threadTs when it is given. Links get no
 * previews.
 */
export async function postToChannel(env, channel, text, threadTs) {
  const reply = await post(
    "https://slack.com/api/chat.postMessage",
    JSON.stringify({
      channel,
      text,
      thread_ts: threadTs,
      unfurl_links: false,
      unfurl_media: false,
    }),
    {
      "Authorization": `Bearer ${env.SLACK_BOT_TOKEN}`,
      "Content-Type": "application/json; charset=utf-8",
    },
  )
  if (!reply.ok) throw new Error(`slack: ${reply.error}`)
}

/** The top-level messages of the last hour in #obsidion-ci, newest first. */
export async function recentCiMessages(env) {
  const reply = await post(
    "https://slack.com/api/conversations.history",
    new URLSearchParams({
      channel: "C0CFDNFTTEE",
      oldest: String(Date.now() / 1000 - 3600),
      limit: "100",
    }),
    { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
  )
  if (!reply.ok) throw new Error(`slack: ${reply.error}`)
  return reply.messages
}
