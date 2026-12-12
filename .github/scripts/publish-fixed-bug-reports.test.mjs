import assert from "node:assert/strict"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  FILTER,
  KEEP_DAYS,
  idsByNetwork,
  issueTexts,
  nextFile,
  run,
} from "./publish-fixed-bug-reports.mjs"

const staging = (n) => `bug-staging-${String(n).padStart(24, "0")}`
const mainnet = (n) => `bug-mainnet-${String(n).padStart(24, "a")}`

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse("2026-11-25T12:00:00.000Z")
const daysAgo = (n) => new Date(NOW - n * DAY).toISOString()

const issue = (
  description,
  comments = [],
  duplicates = [],
  related = [],
  completedAt = daysAgo(1),
) => ({
  completedAt,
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

const read = async (dir, network) =>
  JSON.parse(await readFile(join(dir, `${network}.json`), "utf8"))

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

test("keeps an id's first time, and drops ids published more than KEEP_DAYS ago", () => {
  const file = {
    [staging(1)]: daysAgo(10),
    [staging(2)]: daysAgo(KEEP_DAYS + 1),
    [staging(3)]: daysAgo(KEEP_DAYS),
  }
  const found = new Map([
    [staging(1), daysAgo(1)],
    [staging(0), daysAgo(2)],
  ])
  const next = nextFile(file, found, NOW)
  assert.deepEqual(next, {
    [staging(0)]: daysAgo(2),
    [staging(1)]: daysAgo(10),
    [staging(3)]: daysAgo(KEEP_DAYS),
  })
  assert.deepEqual(Object.keys(next), [staging(0), staging(1), staging(3)])
})

test("files each id under the network it names, never the other one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fixed-bug-reports-"))
  await writeFile(join(dir, "mainnet.json"), JSON.stringify({ [mainnet(9)]: daysAgo(30) }))
  const linear = pages(
    [issue(`${staging(1)} ${mainnet(1)}`, [], [], [], daysAgo(2))],
    [issue("no id", [mainnet(2)], [issue(staging(2))], [], daysAgo(1))],
  )
  await run(dir, {}, linear.query, NOW)
  assert.deepEqual(
    linear.requests.map((v) => v.after),
    [undefined, "cursor-0"],
  )
  assert.deepEqual(await read(dir, "staging"), {
    [staging(1)]: daysAgo(2),
    [staging(2)]: daysAgo(1),
  })
  assert.deepEqual(await read(dir, "mainnet"), {
    [mainnet(1)]: daysAgo(2),
    [mainnet(2)]: daysAgo(1),
    [mainnet(9)]: daysAgo(30),
  })
})

test("gives an id found in two issues the earlier completion, and writes the same bytes on a rerun", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fixed-bug-reports-"))
  const linear = () =>
    pages([issue(staging(1), [], [], [], daysAgo(1)), issue(staging(1), [], [], [], daysAgo(2))])
  await run(dir, {}, linear().query, NOW)
  const first = await readFile(join(dir, "staging.json"), "utf8")
  assert.deepEqual(JSON.parse(first), { [staging(1)]: daysAgo(2) })
  await run(dir, {}, linear().query, NOW + DAY)
  assert.equal(await readFile(join(dir, "staging.json"), "utf8"), first)
})

test("fails on a damaged file rather than replacing it", async () => {
  const dir = await mkdtemp(join(tmpdir(), "fixed-bug-reports-"))
  await writeFile(join(dir, "staging.json"), "{ not json")
  await assert.rejects(run(dir, {}, pages([issue(staging(1))]).query, NOW), SyntaxError)
  assert.equal(await readFile(join(dir, "staging.json"), "utf8"), "{ not json")
})
