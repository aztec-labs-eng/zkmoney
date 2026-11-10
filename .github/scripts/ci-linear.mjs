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

/** Text with Slack's control characters escaped, for use inside a message or link label. */
export const slackEscape = (text) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

/** Posts text to #obsidion-ci as the CI bot, in the thread of threadTs when it is given. */
export async function postToCiChannel(env, text, threadTs) {
  const reply = await post(
    "https://slack.com/api/chat.postMessage",
    JSON.stringify({ channel: "C0CFDNFTTEE", text, thread_ts: threadTs }),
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
