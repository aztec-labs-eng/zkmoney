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

/** Checks that the ping posted once in the channel, linking the PR with its escaped title. */
function assertChannelPing(posts) {
  assertOnePing(posts, undefined)
  assert.ok(posts[0].text.includes(`<${PR_URL}|#37 ci: retry &lt;flaky&gt;>`), posts[0].text)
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

test("replies in the thread of the LabsBox card that links the PR", async () => {
  const { posts, slack } = channel([
    { ts: "4.0", text: `:broom: Deflaking <${PR_URL}3|#373 another PR>` },
    { ts: "3.0", thread_ts: "2.0", text: `a reply that links ${PR_URL}` },
    { ts: "0.5", text: `a message from before the merge that links ${PR_URL}` },
    { ts: "2.0", thread_ts: "2.0", text: `:broom: Deflaking <${PR_URL}|#37 ci: retry>` },
  ])
  await ping(env, slack, noWait)
  assertOnePing(posts, "2.0")
})

test("skips messages that link the PR but are not the LabsBox card", async () => {
  const { posts, slack } = channel([
    { ts: "4.0", text: `can someone look at ${PR_URL}?` },
    { ts: "3.0", text: `someone: LabsBox should be deflaking <${PR_URL}|#37 ci: retry>, but ...` },
  ])
  await ping(env, slack, noWait)
  assertChannelPing(posts)
})

test("waits for a card that LabsBox posts after the ping starts", async () => {
  const { posts, slack } = channel([], [{ ts: "5.0", text: `:broom: Deflaking <${PR_URL}|#37>` }])
  await ping(env, slack, noWait)
  assertOnePing(posts, "5.0")
})

test("posts in the channel when LabsBox posts no card", async () => {
  const { posts, slack } = channel([])
  await ping(env, slack, noWait)
  assertChannelPing(posts)
})

test("posts in the channel when it cannot read the channel", async () => {
  const { posts, slack } = channel([])
  slack.recent = async () => {
    throw new Error("slack: missing_scope")
  }
  await ping(env, slack, noWait)
  assertChannelPing(posts)
})

test("posts in the channel when the thread reply fails", async () => {
  const { posts, slack } = channel([{ ts: "2.0", text: `Deflaking <${PR_URL}|#37>` }])
  const post = slack.post
  slack.post = async (text, threadTs) => {
    if (threadTs) throw new Error("slack: thread_not_found")
    return post(text, threadTs)
  }
  await ping(env, slack, noWait)
  assertChannelPing(posts)
})
