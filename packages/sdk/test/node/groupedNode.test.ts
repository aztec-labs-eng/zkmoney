import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { ProtocolContractAddress } from "@aztec-labs/protocol-contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { BlockParameter } from "@aztec-labs/stdlib/block"
import { AppTaggingSecret, SiloedTag } from "@aztec-labs/stdlib/logs"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { TxHash } from "@aztec-labs/stdlib/tx"
import type { Tx } from "@aztec-labs/stdlib/tx"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createGroupedNode } from "../../src/node/createNode.js"
import { MIN_START_GAP_MS } from "@obsidion/core/cadence"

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

/** A module of the installed, patched PXE. */
const load = (path: string) => {
  const pxeDest = dirname(dirname(createRequire(import.meta.url).resolve("@aztec-labs/pxe/config")))
  return import(pathToFileURL(join(pxeDest, path)).href)
}

/** Runs the installed, patched PXE's recipient sync for two secrets over `nodeFor`'s node. */
async function syncTwoSecrets(nodeFor: (clientFor: (group: string) => AztecNode) => AztecNode) {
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

  it("routes each method by its table, and sends only sendTx without jitter", async () => {
    vi.useFakeTimers({ now: 1 })
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor, jitterMs: 1000 })
    const hash = TxHash.random()
    const user = AztecAddress.fromNumberUnsafe(99)
    const value = Fr.random()
    const blockHash = Fr.random()

    await Promise.all([
      node.sendTx(fakeTx(hash)),
      node.getTxReceipt(hash),
      node.getNullifierMembershipWitness(BLOCK, value),
      node.getBlockHashMembershipWitness(BLOCK, value),
      node.getBlock(37 as unknown as BlockParameter),
      node.getBlock(blockHash as unknown as BlockParameter),
      node.getBlock("latest"),
      node.getPublicStorageAt(BLOCK, user, value),
      node.getPublicStorageAt(BLOCK, ProtocolContractAddress.ContractInstanceRegistry, value),
      node.getPublicDataWitness(BLOCK, value),
      node.getContract(ProtocolContractAddress.FeeJuice),
      node.getContract(user),
      vi.advanceTimersByTimeAsync(2000),
    ])

    const leaf = (tree: string) => expect.stringMatching(new RegExp(`^leaf:${tree}:\\d+$`))
    expect(calls.map((c) => [c.method, c.group, c.at > 1])).toEqual(
      expect.arrayContaining([
        ["sendTx", `tx:${hash}`, false],
        ["getTxReceipt", `tx:${hash}`, true],
        ["getNullifierMembershipWitness", leaf("nullifier"), true],
        ["getBlockHashMembershipWitness", leaf("archive"), true],
        ["getBlock", "block:5", true],
        ["getBlock", expect.stringMatching(/^block:\d+$/), true],
        ["getBlock", "shared", false],
        ["getPublicStorageAt", `contract:${user}`, true],
        ["getPublicStorageAt", leaf("public-data"), true],
        ["getPublicDataWitness", leaf("public-data"), true],
        ["getContract", "shared", false],
        ["getContract", `contract:${user}`, true],
      ]),
    )
    expect(calls).toHaveLength(12)
    const nodeGroup = /^[a-z]+(?::[A-Za-z0-9_-]{1,80}){0,2}$/
    expect(calls.every((c) => nodeGroup.test(c.group))).toBe(true)
  })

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

  it("sends each secret's sender-sync query through its own group in the patched PXE", async () => {
    const [sender, cache] = await Promise.all([
      load("tagging/sender_sync/utils/load_and_store_new_tagging_indexes.js"),
      load("node/caching_aztec_node.js"),
    ])
    const { calls, clientFor } = recordingClients()
    const node = cache.withCache(createGroupedNode({ clientFor }))
    const app = AztecAddress.fromNumberUnsafe(7)
    const secrets = [new AppTaggingSecret(Fr.random(), app), new AppTaggingSecret(Fr.random(), app)]
    const store = { mergePendingIndexes: () => Promise.resolve() }
    const anchor = { number: 5, hash: Fr.random() }

    for (const secret of secrets)
      await sender.loadAndStoreNewTaggingIndexes(secret, 0, 3, node, store, anchor, "c")

    const tagCalls = calls.filter((c) => c.method === "getPrivateLogsByTags")
    const groups = [...new Set(tagCalls.map((c) => c.group))]
    expect(groups).toHaveLength(2)
    expect(groups.every((g) => /^tags:[0-9a-f]{40}$/.test(g))).toBe(true)
    for (const [i, secret] of secrets.entries()) {
      const first = String(await SiloedTag.compute({ extendedSecret: secret, index: 0 }))
      const sent = tagCalls.filter((c) => tagsOf(c.args[0]).map(String).includes(first))
      expect(sent.map((c) => c.group)).toEqual([groups[i]])
    }
  })

  it("keeps the original merged tag query in the patched PXE over a plain node", async () => {
    const { calls, firstTags } = await syncTwoSecrets((clientFor) => clientFor("plain"))

    // A MAX_RPC_LEN chunk spans both secrets' windows, which a per-secret query never does.
    expect(calls.some((c) => firstTags.every((tag) => c.tags.includes(tag)))).toBe(true)
  })

  it("starts a sync's groups over the window, the gap apart, never delaying shared or sendTx", async () => {
    vi.useFakeTimers({ now: 0 })
    const { calls, clientFor } = recordingClients()
    const node = createGroupedNode({ clientFor, jitterMs: 2000 })
    const hashes = Array.from({ length: 12 }, () => TxHash.random())

    await Promise.all([
      node.getBlockNumber(),
      node.sendTx(fakeTx(TxHash.random())),
      ...hashes.map((hash) => node.getTxReceipt(hash)),
      vi.advanceTimersByTimeAsync(2600),
    ])

    expect(calls.slice(0, 2).map((c) => [c.method, c.at])).toEqual([
      ["getBlockNumber", 0],
      ["sendTx", 0],
    ])
    const starts = calls
      .slice(2)
      .map((c) => c.at)
      .sort((a, b) => a - b)
    starts
      .slice(1)
      .forEach((at, i) => expect(at - starts[i]!).toBeGreaterThanOrEqual(MIN_START_GAP_MS))
    expect(starts.slice(0, 10).every((at) => at < 2000)).toBe(true)

    // A second call inside the group's burst is not delayed again.
    const again = node.getTxReceipt(calls.at(-1)!.args[0] as TxHash)
    await vi.advanceTimersByTimeAsync(0)
    await again
    expect(calls.at(-1)!.at).toBe(2600)
  })

  it("does not delay a group's next request again after a slow answer", async () => {
    vi.useFakeTimers({ now: 0 })
    const { calls, clientFor } = recordingClients(3000)
    const node = createGroupedNode({ clientFor, jitterMs: 1000, random: () => 0.5 })
    const read = () => node.getPublicStorageAt(BLOCK, AztecAddress.fromNumberUnsafe(1), new Fr(2))

    const first = read()
    await vi.advanceTimersByTimeAsync(3500)
    await first
    const second = read()
    await vi.advanceTimersByTimeAsync(3000)
    await second

    expect(calls.map((c) => c.at)).toEqual([400, 3500])
  })
})
