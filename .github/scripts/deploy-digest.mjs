#!/usr/bin/env node
/**
 * Posts the PRs a successful deploy shipped to Slack: the commits from the head of the workflow's
 * previous successful run to this run's head, grouped by the type in each PR title.
 * scheduled-deploy.yml runs it after the wallet deploys.
 */

import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { postToChannel, slackEscape } from "./ci-linear.mjs"

/** The most entry lines a message lists. The rest link the compare view. */
const MAX_LINES = 50

const SECTIONS = ["Features", "Fixes", "Other", "Direct commits"]
const SECTION_OF_TYPE = { feat: "Features", fix: "Fixes" }
const EVENTS = { schedule: "scheduled", workflow_dispatch: "manual" }
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

const short = (sha) => sha.slice(0, 7)
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`
const pad = (n) => String(n).padStart(2, "0")
const link = (url, label) => `<${url}|${label}>`

function utc(iso) {
  const d = new Date(iso)
  return (
    `${DAYS[d.getUTCDay()]} ${pad(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ` +
    `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
  )
}

/**
 * The commits on head's first-parent line, oldest first, so a merged branch counts as its merge
 * commit alone.
 */
function firstParentLine(commits, head) {
  const bySha = new Map(commits.map((c) => [c.sha, c]))
  const line = []
  for (let c = bySha.get(head); c; c = bySha.get(c.parents[0]?.sha)) line.push(c)
  return line.reverse()
}

/**
 * The PR a commit merged: the "(#n)" a squash merge's first line ends with, or a merge commit's
 * "Merge pull request #n" line with the PR title below it. A commit with neither is a direct commit.
 */
function entry({ sha, commit }) {
  const [first, ...rest] = commit.message.split("\n").map((line) => line.trim())
  const squash = first.match(/\s*\(#(\d+)\)$/)
  if (squash) return { sha, pr: Number(squash[1]), title: first.slice(0, squash.index) }
  const merge = first.match(/^Merge pull request #(\d+) from /)
  if (merge) return { sha, pr: Number(merge[1]), title: rest.find(Boolean) ?? first }
  return { sha, pr: null, title: first }
}

function section(entry) {
  if (entry.pr === null) return "Direct commits"
  const type = entry.title.match(/^(\w+)(?:\([^)]*\))?!?:/)?.[1].toLowerCase()
  return SECTION_OF_TYPE[type] ?? "Other"
}

function counts(items) {
  const prs = items.filter((e) => e.pr !== null).length
  const direct = items.length - prs
  return [prs && plural(prs, "PR"), direct && plural(direct, "direct commit")]
    .filter(Boolean)
    .join(", ")
}

/**
 * The Slack message for a deploy of target by run, or null when it shipped nothing new. previous is
 * the head commit of the workflow's last successful run, or null when there is none, and commits are
 * the commits from previous to the run's head. It ends with a link to the target's wallet.
 */
export function digest({
  repoUrl,
  walletUrl,
  target,
  run,
  previous,
  commits,
  maxLines = MAX_LINES,
}) {
  const head = run.head_sha
  const checkOut = `Check out the changes at <${walletUrl}>`
  const attempt = run.run_attempt > 1 ? `, attempt ${run.run_attempt}` : ""
  const when = `${EVENTS[run.event] ?? run.event} run, ${utc(run.run_started_at)}${attempt}`
  if (previous === null) {
    return [
      `*${link(run.html_url, `zk.money ${target} deploy — deployed ${short(head)}`)}*`,
      `\`${short(head)}\` · ${when} · no earlier successful run to compare with`,
      "",
      checkOut,
    ].join("\n")
  }
  const items = firstParentLine(commits, head).map(entry)
  if (items.length === 0) return null

  const compare = `${repoUrl}/compare/${previous}...${head}`
  const lines = [
    `*${link(run.html_url, `zk.money ${target} deploy — ${counts(items)} shipped`)}*`,
    `${link(compare, `${short(previous)}…${short(head)}`)} · ${plural(
      commits.length,
      "commit",
    )} · ${when}`,
  ]
  let shown = 0
  for (const name of SECTIONS) {
    const group = items.filter((e) => section(e) === name)
    const listed = group.slice(0, Math.max(0, maxLines - shown))
    shown += listed.length
    if (listed.length === 0) continue
    lines.push("", `*${name} (${group.length})*`)
    for (const e of listed) {
      const ref =
        e.pr === null
          ? link(`${repoUrl}/commit/${e.sha}`, short(e.sha))
          : link(`${repoUrl}/pull/${e.pr}`, `#${e.pr}`)
      lines.push(`• ${ref} ${slackEscape(e.title)}`)
    }
  }
  if (shown < items.length) {
    lines.push("", `…and ${items.length - shown} more in the ${link(compare, "compare view")}`)
  }
  lines.push("", checkOut)
  return lines.join("\n")
}

/**
 * The run runId of repo, the head commit of the workflow's last successful run on main before it,
 * and the commits from that commit to the run's head. A rerun finishes when its latest attempt
 * does, so the last run is the one that finished last. get(path) reads the GitHub REST API.
 */
export async function shipped(get, repo, runId) {
  const run = await get(`/repos/${repo}/actions/runs/${runId}`)
  const { workflow_runs: runs } = await get(
    `/repos/${repo}/actions/workflows/${run.workflow_id}/runs?branch=main&status=success&per_page=10`,
  )
  const last = runs
    .filter((r) => r.id !== run.id)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0]
  const previous = last?.head_sha ?? null
  const commits = []
  if (previous !== null && previous !== run.head_sha) {
    for (let page = 1; ; page++) {
      const compare = await get(
        `/repos/${repo}/compare/${previous}...${run.head_sha}?per_page=100&page=${page}`,
      )
      commits.push(...compare.commits)
      if (compare.commits.length === 0 || commits.length >= compare.total_commits) break
    }
  }
  return { run, previous, commits }
}

/** A target's wallet, at the host iac/modules/app-tier/web-wallet.tf gives it: wallet.<domain>. */
function walletUrl(target) {
  const { domain } = JSON.parse(readFileSync(`targets/${target}.json`, "utf8"))
  return `https://wallet.${domain}`
}

async function githubGet(env, path) {
  const response = await fetch(`${env.GITHUB_API_URL}${path}`, {
    headers: {
      "Accept": "application/vnd.github+json",
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`GET ${path}: ${response.status} ${await response.text()}`)
  return response.json()
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  try {
    const { run, previous, commits } = await shipped(
      (path) => githubGet(env, path),
      env.GITHUB_REPOSITORY,
      env.GITHUB_RUN_ID,
    )
    const repoUrl = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}`
    const text = digest({
      repoUrl,
      walletUrl: walletUrl(env.TARGET),
      target: env.TARGET,
      run,
      previous,
      commits,
    })
    if (text === null) console.log("deploy-digest: nothing new since the last successful deploy")
    else await postToChannel(env, env.DIGEST_CHANNEL, text)
  } catch (error) {
    console.error(`deploy-digest: ${error}`)
    process.exitCode = 1
  }
}
