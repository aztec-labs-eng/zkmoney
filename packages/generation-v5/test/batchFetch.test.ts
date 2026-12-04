// The adapter compiles only inside the pinned v5 checkout, but batchFetch.ts imports nothing, so
// node's own runner reads it here without a build.
import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  MAX_REQUEST_BYTES,
  splitBatches,
  withApiKey,
  type RpcFetch,
} from "../adapter/batchFetch.ts"

const HOST = "https://v5-node.example"
const hex = (seed: number) => `0x${seed.toString(16).padStart(64, "0")}`

/** One `getPrivateLogsByTags` call as the v5 tag sync sends it: a chunk of 100 tags. */
function tagCall(id: number, tag: (i: number) => unknown) {
  return {
    jsonrpc: "2.0",
    id,
    method: "aztec_getPrivateLogsByTags",
    params: [
      {
        tags: Array.from({ length: 100 }, (_, i) => tag(id * 100 + i)),
        referenceBlock: hex(160735),
        toBlock: 160736,
        includeEffects: true,
      },
    ],
  }
}

/** A node that answers every call, and the bodies and headers it was sent. */
function node(fail?: (body: { id: number }[]) => boolean) {
  const posts: { bytes: number; headers: Record<string, string> }[] = []
  const fetch: RpcFetch = async (_host, body, headers = {}) => {
    const calls = body as { id: number }[]
    posts.push({ bytes: JSON.stringify(body).length, headers })
    if (fail?.(calls)) throw new Error("Error fetching from host: TypeError: Load failed")
    return {
      response: calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: [[`log-${id}`]] })),
      headers: { get: () => null },
    }
  }
  return { fetch, posts }
}

describe("splitBatches", () => {
  const rounds: [string, (i: number) => unknown][] = [
    ["a 4,600-tag sync round", (i) => hex(i)],
    [
      "a pagination round",
      (i) => ({
        tag: hex(i),
        afterLog: { blockNumber: 160000 + i, txIndexWithinBlock: 3, logIndexWithinTx: 7 },
      }),
    ],
  ]
  for (const [round, tag] of rounds)
    it(`sends ${round} as POSTs within the limit, answered in order`, async () => {
      const batch = Array.from({ length: 46 }, (_, id) => tagCall(id, tag))
      assert.ok(JSON.stringify(batch).length > MAX_REQUEST_BYTES)
      const { fetch, posts } = node()

      const { response } = await splitBatches(fetch, JSON.stringify)(HOST, batch)

      assert.ok(posts.length > 1)
      for (const post of posts) assert.ok(post.bytes <= MAX_REQUEST_BYTES, `${post.bytes} bytes`)
      assert.deepEqual(
        response,
        batch.map(({ id }) => ({ jsonrpc: "2.0", id, result: [[`log-${id}`]] })),
      )
    })

  it("sends a batch within the limit as it is", async () => {
    const batch = [tagCall(0, hex), tagCall(1, hex)]
    const { fetch, posts } = node()

    await splitBatches(fetch, JSON.stringify)(HOST, batch)

    assert.deepEqual(posts, [{ bytes: JSON.stringify(batch).length, headers: {} }])
  })

  it("fails only the calls of a POST that fails", async () => {
    const batch = Array.from({ length: 46 }, (_, id) => tagCall(id, hex))
    const { fetch } = node((calls) => calls.some(({ id }) => id === 0))

    const { response } = await splitBatches(fetch, JSON.stringify)(HOST, batch)

    const answers = response as { id: number; error?: { message: string }; result?: unknown }[]
    const failed = answers.filter((a) => a.error).map((a) => a.id)
    assert.equal(failed[0], 0)
    assert.ok(failed.length < batch.length)
    assert.deepEqual(
      answers.filter((a) => a.result).map((a) => a.id),
      batch.map(({ id }) => id).filter((id) => !failed.includes(id)),
    )
    assert.match(answers.find((a) => a.error)?.error?.message ?? "", /Load failed/)
  })

  it("puts the API key on every POST of a split batch", async () => {
    const batch = Array.from({ length: 46 }, (_, id) => tagCall(id, hex))
    const { fetch, posts } = node()

    await splitBatches(withApiKey(fetch, "x-api-key", "key"), JSON.stringify)(HOST, batch)

    assert.ok(posts.length > 1)
    assert.deepEqual(
      posts.map((p) => p.headers),
      posts.map(() => ({ "x-api-key": "key" })),
    )
  })
})
