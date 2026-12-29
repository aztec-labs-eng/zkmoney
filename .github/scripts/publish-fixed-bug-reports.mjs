#!/usr/bin/env node
/**
 * Publishes which wallet bug reports are fixed. A wallet gives each bug report a hidden id,
 * bug-<network>-<24 hex>, that its email brings into a ZKM issue. For each ZKM issue completed in
 * the last three days, this collects the ids in the issue, its comments, and the issues marked as its
 * duplicates, and adds each id to its own network's file in the given directory, a checkout of
 * this repository's fixed-bug-reports branch. <network>.json maps each fixed id to when its issue
 * was completed. An id keeps the time it was first published, and one published more than KEEP_DAYS
 * ago is dropped. The wallet reads only its own network's file. Logs counts only, never issue text.
 */

import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { TEAM_ID, linear } from "./ci-linear.mjs"

export const NETWORKS = ["staging", "mainnet"]

export const KEEP_DAYS = 183

const ID = /\bbug-(staging|mainnet)-[0-9a-f]{24}\b/g

/** The report ids in texts, each once, grouped by the network its prefix names. */
export function idsByNetwork(texts) {
  const groups = { staging: new Set(), mainnet: new Set() }
  for (const text of texts) {
    for (const [id, network] of (text ?? "").matchAll(ID)) groups[network].add(id)
  }
  return { staging: [...groups.staging], mainnet: [...groups.mainnet] }
}

/** The descriptions and comments of an issue and of the issues marked as its duplicates. */
export const issueTexts = (issue) =>
  [
    issue,
    ...issue.inverseRelations.nodes
      .filter((relation) => relation.type === "duplicate")
      .map((relation) => relation.issue),
  ].flatMap((i) => [i.description, ...i.comments.nodes.map((comment) => comment.body)])

/**
 * A network's file with each found id added at its time: an id already in it keeps its first time,
 * and ids published more than KEEP_DAYS before now are dropped. Sorted by id, so a run that finds
 * nothing new writes the same bytes.
 */
export function nextFile(file, found, now) {
  const next = { ...file }
  for (const [id, at] of found) next[id] ??= at
  const oldest = now - KEEP_DAYS * 24 * 60 * 60 * 1000
  return Object.fromEntries(
    Object.entries(next)
      .filter(([, at]) => Date.parse(at) >= oldest)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  )
}

// Only issues that could carry an id, so a run stays far below Linear's complexity budget.
export const FILTER = {
  team: { id: { eq: TEAM_ID } },
  state: { type: { eq: "completed" } },
  completedAt: { gt: "-P3D" },
  or: [
    { description: { contains: "bug-" } },
    { comments: { some: { body: { contains: "bug-" } } } },
    { hasDuplicateRelations: { eq: true } },
  ],
}

const QUERY = `query($filter: IssueFilter!, $after: String) {
  issues(filter: $filter, first: 10, after: $after) {
    nodes {
      completedAt
      description
      comments(first: 50) { nodes { body } }
      inverseRelations(first: 10) {
        nodes { type issue { description comments(first: 50) { nodes { body } } } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

async function readNetworkFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    if (error.code === "ENOENT") return {}
    throw error
  }
}

/** Writes each network's file in dir; the workflow commits whatever changed. */
export async function run(dir, env, query = linear(env), now = Date.now()) {
  const found = { staging: new Map(), mainnet: new Map() }
  let issues = 0
  let after
  do {
    const page = (await query(QUERY, { filter: FILTER, after })).issues
    issues += page.nodes.length
    for (const issue of page.nodes) {
      const groups = idsByNetwork(issueTexts(issue))
      for (const network of NETWORKS) {
        for (const id of groups[network]) {
          const at = found[network].get(id)
          if (!at || issue.completedAt < at) found[network].set(id, issue.completedAt)
        }
      }
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined
  } while (after)
  const counts = []
  for (const network of NETWORKS) {
    const path = join(dir, `${network}.json`)
    const file = nextFile(await readNetworkFile(path), found[network], now)
    await writeFile(path, `${JSON.stringify(file, null, 2)}\n`)
    counts.push(
      `${found[network].size} ${network} ids found, ${Object.keys(file).length} published`,
    )
  }
  console.log(`publish-fixed-bug-reports: ${issues} completed issues; ${counts.join("; ")}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await run(process.argv[2], process.env).catch((error) => {
    console.error(`publish-fixed-bug-reports: ${error.message}`)
    process.exitCode = 1
  })
}
