import assert from "node:assert/strict"
import { test } from "node:test"
import { FILTER, NETWORKS, idsByNetwork, issueTexts, run } from "./mark-fixed-bug-reports.mjs"

const staging = (n) => `bug-staging-${String(n).padStart(24, "0")}`
const mainnet = (n) => `bug-mainnet-${String(n).padStart(24, "a")}`

const issue = (description, comments = [], duplicates = [], related = []) => ({
  description,
  comments: { nodes: comments.map((body) => ({ body })) },
  inverseRelations: {
    nodes: [
      ...duplicates.map((i) => ({ type: "duplicate", issue: i })),
      ...related.map((i) => ({ type: "related", issue: i })),
    ],
  },
})

/** A Linear that answers the pages in turn and records each request's variables. */
function pages(...nodeLists) {
  const requests = []
  const query = async (_query, variables) => {
    const index = requests.push(variables) - 1
    return {
      issues: {
        nodes: nodeLists[index],
        pageInfo: { hasNextPage: index < nodeLists.length - 1, endCursor: `cursor-${index}` },
      },
    }
  }
  return { query, requests }
}

/** An API stub that records each POST and answers that every id was marked. */
function api() {
  const posts = []
  const send = async (url, init) => {
    const { ids } = JSON.parse(init.body)
    posts.push({ url, authorization: init.headers.authorization, ids })
    return new Response(JSON.stringify({ marked: ids.length }))
  }
  return { posts, send }
}

const keys = { BUG_REPORTS_KEY_STAGING: "staging-key", BUG_REPORTS_KEY_MAINNET: "mainnet-key" }

test("reads each well-formed id once and groups it by the network it names", () => {
  const groups = idsByNetwork([
    `Message:\nBroken\n—\nBug report id: ${staging(1)}`,
    `also ${mainnet(1)}, and ${staging(1)} again`,
    `${staging(2).toUpperCase()} bug-testnet-${"0".repeat(24)} ${staging(3)}0 x${staging(4)}`,
    null,
  ])
  assert.deepEqual(groups, { staging: [staging(1)], mainnet: [mainnet(1)] })
})

test("reads an issue, its comments, and its duplicates, but not other relations", () => {
  const duplicate = issue(`dup ${staging(2)}`, [`dup comment ${mainnet(2)}`])
  const related = issue(`related ${staging(3)}`)
  const texts = issueTexts(
    issue(`own ${staging(1)}`, [`comment ${mainnet(1)}`], [duplicate], [related]),
  )
  assert.deepEqual(idsByNetwork(texts), {
    staging: [staging(1), staging(2)],
    mainnet: [mainnet(1), mainnet(2)],
  })
})

test("asks only for completed ZKM issues", () => {
  assert.deepEqual(FILTER.state, { type: { eq: "completed" } })
  assert.equal(FILTER.team.id.eq, "d5aa34a6-5eab-4ba1-ab99-c1c2165a1d35")
})

test("never sends a staging id to mainnet, nor a mainnet id to staging", async () => {
  const linear = pages(
    [issue(`${staging(1)} ${mainnet(1)}`)],
    [issue("no id", [mainnet(2)], [issue(staging(2))])],
  )
  const { posts, send } = api()
  await run(keys, linear.query, send)
  assert.deepEqual(
    linear.requests.map((v) => v.after),
    [undefined, "cursor-0"],
  )
  assert.deepEqual(posts, [
    {
      url: NETWORKS.staging.url,
      authorization: "Bearer staging-key",
      ids: [staging(1), staging(2)],
    },
    {
      url: NETWORKS.mainnet.url,
      authorization: "Bearer mainnet-key",
      ids: [mainnet(1), mainnet(2)],
    },
  ])
  assert.equal(NETWORKS.staging.url, "https://api.staging.zk.money/v1/usage/bug-reports/fixed")
  assert.equal(NETWORKS.mainnet.url, "https://api.zk.money/v1/usage/bug-reports/fixed")
})

test("skips a network whose key is unset", async () => {
  const { posts, send } = api()
  await run(
    { BUG_REPORTS_KEY_MAINNET: "mainnet-key" },
    pages([issue(`${staging(1)} ${mainnet(1)}`)]).query,
    send,
  )
  assert.deepEqual(
    posts.map((p) => p.url),
    [NETWORKS.mainnet.url],
  )
})

test("sends at most 200 ids a request", async () => {
  const ids = Array.from({ length: 201 }, (_, n) => staging(n))
  const { posts, send } = api()
  await run(keys, pages([issue(ids.join(" "))]).query, send)
  assert.deepEqual(
    posts.map((p) => p.ids.length),
    [200, 1],
  )
})

test("tries every network before failing on a refusal", async () => {
  const urls = []
  const send = async (url) => {
    urls.push(url)
    return new Response("{}", { status: url === NETWORKS.staging.url ? 401 : 200 })
  }
  await assert.rejects(
    run(keys, pages([issue(`${staging(1)} ${mainnet(1)}`)]).query, send),
    /staging: HTTP 401/,
  )
  assert.deepEqual(urls, [NETWORKS.staging.url, NETWORKS.mainnet.url])
})
