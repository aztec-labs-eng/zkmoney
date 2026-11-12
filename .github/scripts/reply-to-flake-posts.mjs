#!/usr/bin/env node
/**
 * Replies in the thread of each flake post that CI3 made in #obsidion-ci during this main run. The
 * reply links the flake's log, the test's line and its .test_patterns.yml entry, and asks the
 * owner to fix the flake and remove the entry. CI3's own post stays as CI3 wrote it.
 */

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { postToCiChannel, recentCiMessages, slackEscape } from "./ci-linear.mjs"

/** The text of a Slack message without its escapes. */
const unescape = (text) =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&")

/** CI3's flake post: { mentions, cmd, log }, or undefined for any other message. */
export const flakePost = (text) => {
  const match = text?.match(/Test flaked on \*main\*: `([^`]+)` <?(https?:\/\/[^\s|>]+)/)
  if (!match) return undefined
  const head = text.slice(0, match.index)
  return {
    mentions: [...head.matchAll(/<@(\w+)>/g)].map((m) => m[1]),
    cmd: unescape(match[1]),
    log: match[2],
  }
}

/** A YAML scalar as written on one line: single-quoted, double-quoted or plain. */
const scalar = (raw) => {
  const value = raw.replace(/\s+#.*$/, "").trim()
  if (value.startsWith("'")) return value.slice(1, -1).replaceAll("''", "'")
  if (value.startsWith('"')) return JSON.parse(value)
  return value
}

/**
 * The retry entries of .test_patterns.yml: { line, regex, owners } with owners as Slack member ids.
 * Reads the file's own layout (one key per line, owners given by the aliases under names) rather
 * than any YAML.
 */
export const patternEntries = (yaml) => {
  const aliases = {}
  const entries = []
  yaml.split("\n").forEach((text, index) => {
    const alias = text.match(/^\s*- [\w-]+: &([\w-]+) "(\w+)"/)
    if (alias) aliases[alias[1]] = alias[2]
    const regex = text.match(/^\s*- regex: (.+)$/)
    if (regex) entries.push({ line: index + 1, regex: scalar(regex[1]), owners: [], retry: false })
    const entry = entries.at(-1)
    if (!entry || regex) return
    if (/^\s*retry: true\b/.test(text)) entry.retry = true
    const owners = text.match(/^\s*owners: \[(.*)\]/)
    if (owners) {
      entry.owners = owners[1]
        .split(",")
        .map((owner) => aliases[owner.trim().replace(/^\*/, "")])
        .filter(Boolean)
    }
  })
  return entries.filter((entry) => entry.retry)
}

/**
 * The entry a flake post is about: the first retry entry whose regex matches the command,
 * preferring one whose owners the post tags. CI3 also checks an entry's error_regex against the
 * log, which this cannot see.
 */
export const entryFor = (entries, { cmd, mentions }) => {
  const matching = entries.filter((entry) => {
    try {
      return new RegExp(entry.regex).test(cmd)
    } catch {
      return false
    }
  })
  return matching.find((entry) => entry.owners.some((id) => mentions.includes(id))) ?? matching[0]
}

/** The path and line of the test file a `scripts/run_test.sh <package> <file>[:line]` names. */
export const testPath = (cmd) => {
  const match = cmd.match(
    /^scripts\/run_test\.sh (\S+\/\S+) (\S+\.(?:test|spec)\.\S+?)(?::(\d+))?(?:\s|$)/,
  )
  return match && { path: `${match[1]}/${match[2]}`, line: match[3] }
}

/** The thread reply for a flake post, with links into the repository at sha. */
export const flakeReply = (post, entry, repo, sha) => {
  const blob = `https://github.com/${repo}/blob/${sha}`
  const test = testPath(post.cmd)
  const cmd = slackEscape(post.cmd)
  const testLink = test
    ? `<${blob}/${test.path}${test.line ? `#L${test.line}` : ""}|${cmd}>`
    : `\`${cmd}\``
  const entryLine = entry ? `#L${entry.line}` : ""
  const patterns = `<${blob}/.test_patterns.yml${entryLine}|flaky test patterns>`
  return (
    `Test <${post.log}|flaked> on main: ${testLink}. This is a known flake and it was retried. ` +
    `As owner, please address this flake and then remove it from ${patterns}.`
  )
}

async function replyToFlakePosts(env) {
  const { GITHUB_REPOSITORY: repo, COMMIT_HASH: sha, RUN_ID: runId } = env
  // ci3.yml runs one main run at a time, so the flake posts since this attempt started are its own.
  const run = JSON.parse(
    execFileSync("gh", ["api", `repos/${repo}/actions/runs/${runId}`], { encoding: "utf8" }),
  )
  const since = Date.parse(run.run_started_at) / 1000
  const entries = patternEntries(readFileSync(".test_patterns.yml", "utf8"))
  const posts = (await recentCiMessages(env, since))
    .filter((message) => !message.thread_ts || message.thread_ts === message.ts)
    .map((message) => ({ ts: message.ts, post: flakePost(message.text) }))
    .filter(({ post }) => post)
  if (!posts.length) return console.log("reply-to-flake-posts: no flake post")
  for (const { ts, post } of posts.reverse()) {
    await postToCiChannel(env, flakeReply(post, entryFor(entries, post), repo, sha), ts)
    console.log(`reply-to-flake-posts: ${post.cmd}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await replyToFlakePosts(process.env).catch((error) => {
    console.error(`reply-to-flake-posts: ${error}`)
    process.exitCode = 1
  })
}
