import assert from "node:assert/strict"
import { test } from "node:test"
import { linkedIssues, ping } from "./ping-deflake.mjs"

test("reads each issue a PR body links once", () => {
  const body = "Part of ZKM-1, and fixes zkm-2. See ZKM-3. Part of ZKM-1 again."
  assert.deepEqual(linkedIssues(body), ["ZKM-1", "ZKM-2"])
  assert.deepEqual(linkedIssues(null), [])
})

const PR_URL = "https://github.com/aztec-labs-eng/obsidion-wallet/pull/37"
const env = {
  PR_URL,
  PR_NUMBER: "37",
  PR_TITLE: "ci: retry <flaky>",
  PR_MERGER: "someone",
  PR_MERGED_AT: "1970-01-01T00:00:06Z",
}

/** Checks that the ping posted once, tagged the merger, and replied under threadTs. */
function assertOnePing(posts, threadTs) {
  assert.equal(posts.length, 1)
  assert.equal(posts[0].threadTs, threadTs)
  assert.match(posts[0].text, /^someone: /)
}

/** Checks that the ping posted once in the channel (case `name`), linking the PR with its escaped title. */
function assertChannelPing(posts, name) {
  assert.equal(posts.length, 1, name)
  assert.equal(posts[0].threadTs, undefined, name)
  assert.ok(
    posts[0].text.includes(`<${PR_URL}|#37 ci: retry &lt;flaky&gt;>`),
    `${name}: ${posts[0].text}`,
  )
}

/** A #obsidion-ci that holds `first` on the first read and `later` after it, and records posts. */
function channel(first, later = first) {
  const posts = []
  let reads = 0
  return {
    posts,
    slack: {
      recent: async () => (reads++ === 0 ? first : later),
      post: async (text, threadTs) => posts.push({ text, threadTs }),
    },
  }
}
const noWait = async () => {}

test("replies in the thread of the LabsBox card for the PR", async () => {
  const { posts, slack } = channel([
    { ts: "6.0", text: `:broom: Deflaking <${PR_URL}3|#373 another PR>` },
    { ts: "5.0", thread_ts: "2.0", text: `:broom: Deflaking <${PR_URL}|#37> in a reply` },
    { ts: "4.0", text: `can someone look at ${PR_URL}?` },
    { ts: "3.0", text: `someone: LabsBox should be deflaking <${PR_URL}|#37 ci: retry>, but ...` },
    { ts: "0.5", text: `:broom: Deflaking <${PR_URL}|#37> before the merge` },
    { ts: "2.0", thread_ts: "2.0", text: `:broom: Deflaking <${PR_URL}|#37 ci: retry>` },
  ])
  await ping(env, slack, noWait)
  assertOnePing(posts, "2.0")
})

test("waits for a card that LabsBox posts after the ping starts", async () => {
  const { posts, slack } = channel([], [{ ts: "5.0", text: `:broom: Deflaking <${PR_URL}|#37>` }])
  await ping(env, slack, noWait)
  assertOnePing(posts, "5.0")
})

test("posts in the channel when it cannot reply under a card", async () => {
  const card = { ts: "2.0", text: `Deflaking <${PR_URL}|#37>` }
  const cases = {
    "no card": (slack) => slack,
    "channel read fails": (slack) => ({
      ...slack,
      recent: async () => {
        throw new Error("slack: missing_scope")
      },
    }),
    "thread reply fails": (slack) => ({
      recent: async () => [card],
      post: async (text, threadTs) => {
        if (threadTs) throw new Error("slack: thread_not_found")
        return slack.post(text, threadTs)
      },
    }),
  }
  for (const [name, broken] of Object.entries(cases)) {
    const { posts, slack } = channel([])
    await ping(env, broken(slack), noWait)
    assertChannelPing(posts, name)
  }
})
