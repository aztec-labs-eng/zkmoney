#!/usr/bin/env node
/**
 * Marks wallet bug reports fixed. A bug report carries a hidden id, bug-<network>-<24 hex>, that its
 * email brings into a ZKM issue. For each ZKM issue completed in the last three days, this collects
 * the ids in the issue, its comments, and the issues marked as its duplicates, and sends each id to
 * its own network's zkmoney-api. A network whose key is unset is skipped. Logs counts only, never
 * issue text.
 */

import { pathToFileURL } from "node:url"
import { TEAM_ID, linear } from "./ci-linear.mjs"

export const NETWORKS = {
  staging: {
    url: "https://api.staging.zk.money/v1/usage/bug-reports/fixed",
    key: "BUG_REPORTS_KEY_STAGING",
  },
  mainnet: {
    url: "https://api.zk.money/v1/usage/bug-reports/fixed",
    key: "BUG_REPORTS_KEY_MAINNET",
  },
}

/** The most ids the API takes in one request. */
const BATCH = 200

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
      description
      comments(first: 50) { nodes { body } }
      inverseRelations(first: 10) {
        nodes { type issue { description comments(first: 50) { nodes { body } } } }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

async function mark(network, ids, env, send) {
  const { url, key } = NETWORKS[network]
  if (!ids.length) return
  if (!env[key]) {
    console.log(`mark-fixed-bug-reports: ${network}: ${key} unset, skipped ${ids.length} ids`)
    return
  }
  for (let i = 0; i < ids.length; i += BATCH) {
    const batch = ids.slice(i, i + BATCH)
    const response = await send(url, {
      method: "POST",
      headers: { "authorization": `Bearer ${env[key]}`, "content-type": "application/json" },
      body: JSON.stringify({ ids: batch }),
      signal: AbortSignal.timeout(20_000),
    })
    if (!response.ok) throw new Error(`${network}: HTTP ${response.status}`)
    const { marked } = await response.json()
    console.log(`mark-fixed-bug-reports: ${network}: marked ${marked} of ${batch.length} ids`)
  }
}

/** Fails after trying every network when one of them refused. */
export async function run(env, query = linear(env), send = fetch) {
  const texts = []
  let issues = 0
  let after
  do {
    const page = (await query(QUERY, { filter: FILTER, after })).issues
    issues += page.nodes.length
    for (const issue of page.nodes) texts.push(...issueTexts(issue))
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : undefined
  } while (after)
  const groups = idsByNetwork(texts)
  console.log(
    `mark-fixed-bug-reports: ${issues} completed issues, ` +
      `${groups.staging.length} staging and ${groups.mainnet.length} mainnet ids`,
  )
  const failed = []
  for (const network of Object.keys(NETWORKS)) {
    await mark(network, groups[network], env, send).catch((error) => failed.push(error.message))
  }
  if (failed.length) throw new Error(failed.join("; "))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await run(process.env).catch((error) => {
    console.error(`mark-fixed-bug-reports: ${error.message}`)
    process.exitCode = 1
  })
}
