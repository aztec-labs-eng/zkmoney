import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { BlockParameter } from "@aztec-labs/stdlib/block"
import { AppTaggingSecret, SiloedTag } from "@aztec-labs/stdlib/logs"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { Tx } from "@aztec-labs/stdlib/tx"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createGroupedNode, createNode, DEFAULT_LEAF_BUCKETS } from "../../src/node/createNode.js"

type Call = { group: string; method: string; args: unknown[]; at: number }

const tagsOf = (query: unknown) => (query as { tags: unknown[] }).tags

type LogsFor = (tag: unknown) => unknown[]

function answer(method: string, args: unknown[], logsFor: LogsFor): unknown {
  if (method === "findLeavesIndexes") return (args[2] as Fr[]).map((v) => ({ data: v.toBigInt() }))
  if (method === "getPrivateLogsByTags" || method === "getPublicLogsByTags")
    return tagsOf(args[0]).map(logsFor)
  if (method === "getTxsByHash") return []
  return undefined
}

/** Clients that record every call with the group they were built for, as plain node clients. */
function recordingClients(logsFor: LogsFor = (tag) => [String(tag)], answerAfterMs = 0) {
  const calls: Call[] = []
  const clientFor = (group: string) =>
    new Proxy({} as AztecNode, {
      get: (_, method) =>
        typeof method !== "string" || method === "then" || method === "forGroup"
          ? undefined
          : (...args: unknown[]) => {
              calls.push({ group, method, args, at: Date.now() })
              const value = answer(method, args, logsFor)
              return answerAfterMs
                ? new Promise((resolve) => setTimeout(() => resolve(value), answerAfterMs))
                : Promise.resolve(value)
            },
    })
  return { calls, clientFor }
}

const BLOCK = 5 as unknown as BlockParameter
const fakeTx = (hash: TxHash) => ({ getTxHash: () => hash } as unknown as Tx)
const groupsOf = (calls: Call[], prefix: string) =>
  new Set(calls.filter((c) => c.group.startsWith(prefix)).map((c) => c.group))

/** The patched PXE's own modules: the patch is what binds tag queries to a group. */
async function patchedPxe() {
  const pxeDest = dirname(dirname(createRequire(import.meta.url).resolve("@aztec-labs/pxe/config")))
  const load = (path: string) => import(pathToFileURL(join(pxeDest, path)).href)
  const [sync, cache] = await Promise.all([
    load("tagging/recipient_sync/sync_tagged_private_logs.js"),
    load("node/caching_aztec_node.js"),
  ])
  return {
    syncTaggedPrivateLogs: sync.syncTaggedPrivateLogs as (...args: unknown[]) => Promise<unknown[]>,
    withCache: cache.withCache as (node: AztecNode) => AztecNode,
  }
}

describe("createGroupedNode", () => {
  afterEach(() => vi.useRealTimers())

  it("restores findLeavesIndexes order across leaf groups", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })
    const values = Array.from({ length: 100 }, () => Fr.random())

    const found = await node.findLeavesIndexes(BLOCK, MerkleTreeId.NULLIFIER_TREE, values)

    expect(found.map((f) => f?.data)).toEqual(values.map((v) => v.toBigInt()))
    expect(groupsOf(calls, "leaf:nullifier:").size).toBeGreaterThan(1)
    expect(calls.every((c) => c.group.startsWith("leaf:nullifier:"))).toBe(true)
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

    const groups = calls.map((c) => c.group)
    expect(groups[0]).toMatch(/^leaf:nullifier:\d+$/)
    expect(groups[1]).toMatch(/^leaf:note-hash:\d+$/)
    expect(new Set(groups.slice(2))).toEqual(new Set([`tx:${spend.toString()}`]))
    expect(new Set(groups).size).toBe(3)
  })

  it("opens at most N leaf groups per tree for 500 notes", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })
    const notes = Array.from({ length: 500 }, () => ({ hash: Fr.random(), nullifier: Fr.random() }))

    await node.findLeavesIndexes(
      BLOCK,
      MerkleTreeId.NULLIFIER_TREE,
      notes.map((n) => n.nullifier),
    )
    await Promise.all(notes.map((n) => node.getNoteHashMembershipWitness(BLOCK, n.hash)))
    await Promise.all(notes.map((n) => node.getLowNullifierMembershipWitness(BLOCK, n.nullifier)))

    expect(groupsOf(calls, "leaf:nullifier:").size).toBeLessThanOrEqual(DEFAULT_LEAF_BUCKETS)
    expect(groupsOf(calls, "leaf:note-hash:").size).toBeLessThanOrEqual(DEFAULT_LEAF_BUCKETS)
  })

  it("routes block hashes to archive leaves and user contract instances to account", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })
    const blockHash = Fr.random() as unknown as Parameters<
      AztecNode["getBlockHashMembershipWitness"]
    >[1]

    await node.getBlockHashMembershipWitness(BLOCK, blockHash)
    await node.getContract(AztecAddress.fromNumberUnsafe(3))
    await node.getContract(AztecAddress.fromFieldUnsafe(Fr.random()))

    expect(calls[0]!.group).toMatch(/^leaf:archive:\d+$/)
    expect(calls.slice(1).map((c) => c.group)).toEqual(["shared", "account"])
  })

  it("routes public storage to account and chain data to shared", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })

    await node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), Fr.random())
    await node.getBlockNumber()
    await node.getNodeInfo()

    expect(calls.map((c) => [c.group, c.method])).toEqual([
      ["account", "getPublicStorageAt"],
      ["shared", "getBlockNumber"],
      ["shared", "getNodeInfo"],
    ])
  })

  it("splits an unbound tag query per tag bucket and keeps its order", async () => {
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor })
    const tags = Array.from({ length: 40 }, () => new SiloedTag(Fr.random()))

    const logs = await node.getPrivateLogsByTags({ tags })

    expect(logs).toEqual(tags.map((t) => [String(t)]))
    expect(calls.every((c) => /^tags:bucket-\d+$/.test(c.group))).toBe(true)
  })

  it("gives two tagging secrets' log queries two groups through the patched PXE", async () => {
    const { calls, clientFor } = recordingClients(() => [])
    const { syncTaggedPrivateLogs, withCache } = await patchedPxe()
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

    await syncTaggedPrivateLogs(
      secrets,
      withCache(createGroupedNode({ clientFor })),
      store,
      header,
      4,
      "change-set",
    )

    const tagCalls = calls.filter((c) => c.method === "getPrivateLogsByTags")
    const groups = [...new Set(tagCalls.map((c) => c.group))]
    expect(groups).toHaveLength(2)
    expect(groups.every((g) => /^tags:[0-9a-f]{40}$/.test(g))).toBe(true)
    for (const secret of secrets)
      expect(groups.join()).not.toContain(secret.secret.toString().slice(2))
    // Each group's tags are one secret's alone.
    const firstTags = await Promise.all(
      secrets.map((s) => SiloedTag.compute({ extendedSecret: s, index: 0 })),
    )
    for (const group of groups) {
      const sent = new Set(
        tagCalls.filter((c) => c.group === group).flatMap((c) => tagsOf(c.args[0])),
      )
      const owners = firstTags.filter((tag) => [...sent].some((t) => String(t) === String(tag)))
      expect(owners).toHaveLength(1)
    }
  })

  it("keeps the original merged tag query in the patched PXE over a plain node", async () => {
    const { calls, clientFor } = recordingClients(() => [])
    const { syncTaggedPrivateLogs, withCache } = await patchedPxe()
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

    await syncTaggedPrivateLogs(secrets, withCache(clientFor("plain")), store, header, 4, "c")

    // One merged query, chunked at MAX_RPC_LEN.
    const sent = calls
      .filter((c) => c.method === "getPrivateLogsByTags")
      .flatMap((c) => tagsOf(c.args[0]).map(String))
    const firstTags = await Promise.all(
      secrets.map((s) => SiloedTag.compute({ extendedSecret: s, index: 0 })),
    )
    expect(new Set(calls.map((c) => c.group))).toEqual(new Set(["plain"]))
    expect(sent.indexOf(String(firstTags[1]))).toBe(sent.length / 2)
    // A chunk spans both windows, which a per-secret query never does.
    const both = calls.some((c) => {
      const tags = tagsOf(c.args[0]).map(String)
      return firstTags.every((tag) => tags.includes(String(tag)))
    })
    expect(both).toBe(true)
  })

  it("spreads the first requests of a block sync's groups over the jitter", async () => {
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
    ])
    await vi.advanceTimersByTimeAsync(1000)
    await sync

    const delays = Object.fromEntries(calls.map((c) => [c.group.split(":")[0], c.at - start]))
    expect(delays).toEqual({ shared: 0, leaf: 100, account: 900, tx: 500 })

    // A second call inside the group's burst is not delayed again.
    const again = node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), new Fr(3))
    await vi.advanceTimersByTimeAsync(0)
    await again
    expect(calls.at(-1)!.at - start).toBe(1000)
  })
})

describe("createGroupedNode jitter", () => {
  afterEach(() => vi.useRealTimers())

  it("does not delay a group's next request again after a slow answer", async () => {
    vi.useFakeTimers()
    const { calls, clientFor } = recordingClients(undefined, 3000)
    const node = createGroupedNode({ clientFor, jitterMs: 1000, random: () => 0.5 })
    const start = Date.now()
    const slot = new Fr(2)
    const address = AztecAddress.fromNumberUnsafe(1)

    const first = node.getPublicStorageAt(BLOCK, address, slot)
    await vi.advanceTimersByTimeAsync(3500)
    await first
    const second = node.getPublicStorageAt(BLOCK, address, slot)
    await vi.advanceTimersByTimeAsync(3000)
    await second

    expect(calls.map((c) => c.at - start)).toEqual([500, 3500])
  })

  it("never delays a send", async () => {
    vi.useFakeTimers()
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor, jitterMs: 1000, random: () => 0.9 })
    const start = Date.now()

    await node.sendTx(fakeTx(TxHash.random()))

    expect(calls[0]!.at - start).toBe(0)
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
