import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { BlockParameter } from "@aztec-labs/stdlib/block"
import { AppTaggingSecret, SiloedTag } from "@aztec-labs/stdlib/logs"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { Tx } from "@aztec-labs/stdlib/tx"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createGroupedNode, createNode } from "../../src/node/createNode.js"

type Call = { group: string; method: string; args: unknown[]; at: number }

const tagsOf = (query: unknown) => (query as { tags: unknown[] }).tags

function answer(method: string, args: unknown[]): unknown {
  if (method === "findLeavesIndexes") return (args[2] as Fr[]).map((v) => ({ data: v.toBigInt() }))
  if (method === "getPrivateLogsByTags" || method === "getPublicLogsByTags")
    return tagsOf(args[0]).map(() => [])
  if (method === "getTxsByHash") return []
  return undefined
}

/** Clients that record every call with the group they were built for, as plain node clients. */
function recordingClients(answerAfterMs = 0) {
  const calls: Call[] = []
  const clientFor = (group: string) =>
    new Proxy({} as AztecNode, {
      get: (_, method) =>
        typeof method !== "string" || method === "then" || method === "forGroup"
          ? undefined
          : (...args: unknown[]) => {
              calls.push({ group, method, args, at: Date.now() })
              const value = answer(method, args)
              return answerAfterMs
                ? new Promise((resolve) => setTimeout(() => resolve(value), answerAfterMs))
                : Promise.resolve(value)
            },
    })
  return { calls, clientFor }
}

const BLOCK = 5 as unknown as BlockParameter
const fakeTx = (hash: TxHash) => ({ getTxHash: () => hash } as unknown as Tx)

/** Runs the installed, patched PXE's recipient sync for two secrets over `nodeFor`'s node. */
async function syncTwoSecrets(nodeFor: (clientFor: (group: string) => AztecNode) => AztecNode) {
  const pxeDest = dirname(dirname(createRequire(import.meta.url).resolve("@aztec-labs/pxe/config")))
  const load = (path: string) => import(pathToFileURL(join(pxeDest, path)).href)
  const [sync, cache] = await Promise.all([
    load("tagging/recipient_sync/sync_tagged_private_logs.js"),
    load("node/caching_aztec_node.js"),
  ])
  const { calls, clientFor } = recordingClients()
  const app = AztecAddress.fromNumberUnsafe(7)
  const secrets = [new AppTaggingSecret(Fr.random(), app), new AppTaggingSecret(Fr.random(), app)]
  const store = {
    getHighestFinalizedIndex: () => Promise.resolve(undefined),
    getHighestAgedIndex: () => Promise.resolve(undefined),
  }
  const header = {
    toBlockParameter: () => Promise.resolve({ number: 5, hash: Fr.random() }),
    globalVariables: { timestamp: 0n },
  }

  await sync.syncTaggedPrivateLogs(
    secrets,
    cache.withCache(nodeFor(clientFor)),
    store,
    header,
    4,
    "c",
  )

  const firstTags = await Promise.all(
    secrets.map(async (s) => String(await SiloedTag.compute({ extendedSecret: s, index: 0 }))),
  )
  const tagCalls = calls
    .filter((c) => c.method === "getPrivateLogsByTags")
    .map((c) => ({ group: c.group, tags: tagsOf(c.args[0]).map(String) }))
  return { calls: tagCalls, secrets, firstTags }
}

describe("createGroupedNode", () => {
  afterEach(() => vi.useRealTimers())

  it("restores findLeavesIndexes order across leaf groups", async () => {
    const { calls, clientFor } = recordingClients()
    const values = Array.from({ length: 100 }, () => Fr.random())

    const found = await createGroupedNode({ clientFor }).findLeavesIndexes(
      BLOCK,
      MerkleTreeId.NULLIFIER_TREE,
      values,
    )

    expect(found.map((f) => f?.data)).toEqual(values.map((v) => v.toBigInt()))
    expect(new Set(calls.map((c) => c.group)).size).toBeGreaterThan(1)
    expect(calls.every((c) => /^leaf:nullifier:\d+$/.test(c.group))).toBe(true)
  })

  it("keeps a note's nullifier check, its note-hash witness and its spending tx apart", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })
    const [noteHash, nullifier, spend] = [Fr.random(), Fr.random(), TxHash.random()]

    await node.findLeavesIndexes(BLOCK, MerkleTreeId.NULLIFIER_TREE, [nullifier])
    await node.getNoteHashMembershipWitness(BLOCK, noteHash)
    await node.simulatePublicCalls(fakeTx(spend))
    await node.sendTx(fakeTx(spend))
    await node.getTxReceipt(spend)
    await node.getTxsByHash([spend])

    const groups = calls.map((c) => c.group)
    expect(groups[0]).toMatch(/^leaf:nullifier:\d+$/)
    expect(groups[1]).toMatch(/^leaf:note-hash:\d+$/)
    expect(new Set(groups.slice(2))).toEqual(new Set([`tx:${spend.toString()}`]))
  })

  it("routes archive leaves, account reads, unbound tags and the rest", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })
    const blockHash = Fr.random() as unknown as Parameters<
      AztecNode["getBlockHashMembershipWitness"]
    >[1]

    await node.getBlockHashMembershipWitness(BLOCK, blockHash)
    await node.getContract(AztecAddress.fromNumberUnsafe(3))
    await node.getContract(AztecAddress.fromFieldUnsafe(Fr.random()))
    await node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), Fr.random())
    await node.getBlockNumber()
    await node.getPrivateLogsByTags({ tags: [new SiloedTag(Fr.random())] })

    expect(calls.map((c) => c.group.replace(/\d+$/, "N"))).toEqual([
      "leaf:archive:N",
      "shared",
      "account",
      "account",
      "shared",
      "tags:bucket-N",
    ])
  })

  it("buckets blocks read by number, so a tx's block never joins shared", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })

    await node.getBlockData(BlockNumber(37))
    await node.getBlock(BlockNumber(69), { includeTransactions: true })
    await node.getBlock("latest")

    expect(calls.map((c) => c.group)).toEqual(["block:5", "block:5", "shared"])
  })

  it("gives two tagging secrets' log queries two groups through the patched PXE", async () => {
    const { calls, secrets, firstTags } = await syncTwoSecrets((clientFor) =>
      createGroupedNode({ clientFor }),
    )

    const groups = [...new Set(calls.map((c) => c.group))]
    expect(groups).toHaveLength(2)
    expect(groups.every((g) => /^tags:[0-9a-f]{40}$/.test(g))).toBe(true)
    for (const secret of secrets)
      expect(groups.join()).not.toContain(secret.secret.toString().slice(2))
    for (const group of groups) {
      const sent = calls.filter((c) => c.group === group).flatMap((c) => c.tags)
      expect(firstTags.filter((tag) => sent.includes(tag))).toHaveLength(1)
    }
  })

  it("keeps the original merged tag query in the patched PXE over a plain node", async () => {
    const { calls, firstTags } = await syncTwoSecrets((clientFor) => clientFor("plain"))

    // A MAX_RPC_LEN chunk spans both secrets' windows, which a per-secret query never does.
    expect(calls.some((c) => firstTags.every((tag) => c.tags.includes(tag)))).toBe(true)
  })

  it("jitters a group's first request only, never shared or sendTx", async () => {
    vi.useFakeTimers()
    const { calls, clientFor } = recordingClients()
    const draws = [0.1, 0.9, 0.5]
    const node = createGroupedNode({ clientFor, jitterMs: 1000, random: () => draws.shift() ?? 0 })
    const start = Date.now()

    const sync = Promise.all([
      node.getBlockNumber(),
      node.getNoteHashMembershipWitness(BLOCK, new Fr(1)),
      node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), new Fr(2)),
      node.getTxReceipt(TxHash.random()),
      node.sendTx(fakeTx(TxHash.random())),
    ])
    await vi.advanceTimersByTimeAsync(1000)
    await sync

    const delays = Object.fromEntries(calls.map((c) => [c.method, c.at - start]))
    expect(delays).toEqual({
      getBlockNumber: 0,
      getNoteHashMembershipWitness: 100,
      getPublicStorageAt: 900,
      getTxReceipt: 500,
      sendTx: 0,
    })

    // A second call inside the group's burst is not delayed again.
    const again = node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), new Fr(3))
    await vi.advanceTimersByTimeAsync(0)
    await again
    expect(calls.at(-1)!.at - start).toBe(1000)
  })

  it("does not delay a group's next request again after a slow answer", async () => {
    vi.useFakeTimers()
    const { calls, clientFor } = recordingClients(3000)
    const node = createGroupedNode({ clientFor, jitterMs: 1000, random: () => 0.5 })
    const start = Date.now()
    const read = () => node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), new Fr(2))

    const first = read()
    await vi.advanceTimersByTimeAsync(3500)
    await first
    const second = read()
    await vi.advanceTimersByTimeAsync(3000)
    await second

    expect(calls.map((c) => c.at - start)).toEqual([500, 3500])
  })
})

describe("createNode with a route", () => {
  afterEach(() => vi.unstubAllGlobals())

  const route = { path: "/tx:0xabc", headers: { "X-Obsidion-Node-Upstream": "https://node.test" } }

  it("posts to the routed path with the route's headers and the API key", async () => {
    const fetch = vi.fn((_url: string, init: RequestInit) => {
      const batch = JSON.parse(String(init.body)) as { id: number }[]
      return Promise.resolve(
        Response.json(batch.map(({ id }) => ({ jsonrpc: "2.0", id, result: 7 }))),
      )
    })
    vi.stubGlobal("fetch", fetch)

    await createNode("http://127.0.0.1:1/svc/node", "key", 0, route).getBlockNumber()

    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe("http://127.0.0.1:1/svc/node/tx:0xabc")
    expect(init.headers).toMatchObject({ ...route.headers, "x-api-key": "key" })
  })

  it("never names the routed path in an error", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(Response.json({ error: { message: "down" } }, { status: 503 })),
    )

    const error = (await createNode("http://127.0.0.1:1/svc/node", undefined, 0, route)
      .getBlockNumber()
      .catch((e: unknown) => e)) as Error

    expect(error.message).toContain("http://127.0.0.1:1/svc/node")
    expect(`${error.message}${error.stack}`).not.toContain("tx:0xabc")
  })
})
