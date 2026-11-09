import assert from "node:assert/strict"
import { test } from "node:test"
import { linkedIssues, ping } from "./ping-deflake.mjs"

test("reads each issue a PR body links once", () => {
  const body = "Part of ZKM-1, and fixes zkm-2. See ZKM-3. Part of ZKM-1 again."
  assert.deepEqual(linkedIssues(body), ["ZKM-1", "ZKM-2"])
  assert.deepEqual(linkedIssues(null), [])
})

const PR_URL = "https://github.com/aztec-labs-eng/obsidion-wallet/pull/37"
const env = { PR_URL, PR_NUMBER: "37", PR_TITLE: "ci: retry <flaky>", PR_MERGER: "someone" }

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
    { ts: "2.0", thread_ts: "2.0", text: `:broom: Deflaking <${PR_URL}|#37 ci: retry>` },
  ])
  await ping(env, slack, noWait)
  assert.deepEqual(posts, [{ text: "someone: LabsBox is deflaking this PR.", threadTs: "2.0" }])
})

test("finds a card whose link is only in its blocks", async () => {
  const card = {
    ts: "2.0",
    text: "",
    blocks: [{ type: "section", text: { text: `<${PR_URL}|#37>` } }],
  }
  const { posts, slack } = channel([card])
  await ping(env, slack, noWait)
  assert.equal(posts[0].threadTs, "2.0")
})

test("waits for a card that LabsBox posts after the ping starts", async () => {
  const { posts, slack } = channel([], [{ ts: "5.0", text: `:broom: Deflaking <${PR_URL}|#37>` }])
  await ping(env, slack, noWait)
  assert.equal(posts[0].threadTs, "5.0")
})

test("posts in the channel when LabsBox posts no card", async () => {
  const { posts, slack } = channel([])
  await ping(env, slack, noWait)
  assert.deepEqual(posts, [
    {
      text: `someone: LabsBox posted no thread for deflaking <${PR_URL}|#37 ci: retry &lt;flaky&gt;> within a minute.`,
      threadTs: undefined,
    },
  ])
})
