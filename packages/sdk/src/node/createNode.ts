import { createAztecNodeClient, type AztecNode } from "@aztec-labs/aztec.js/node"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { defaultFetch, makeFetch, type JsonRpcFetch } from "@aztec-labs/foundation/json-rpc/client"
import { isProtocolContract } from "@aztec-labs/protocol-contracts"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MerkleTreeId } from "@aztec-labs/stdlib/trees"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"

/**
 * How long a client reuses one `getNodeInfo` answer.
 *
 * Node info is deployment identity — rollup and protocol contract addresses, versions, the
 * network's per-tx limits — so it does not move with the chain the way a block or a note does.
 * Bounded rather than permanent because `txsLimits` feeds the gas limits on every send, and an
 * operator retuning a live node should reach the wallet without a reload.
 */
export const NODE_INFO_TTL_MS = 5 * 60_000

/**
 * Serve `getNodeInfo` from one answer per client, and the genesis block from one answer ever.
 *
 * Over twenty call sites reach for node info — account construction, gas settings, registration,
 * the paylink sweep — and each one was a round-trip carrying the whole node descriptor. The genesis
 * block never changes; PXE creation reads it, so a boot can fetch it early and PXE gets it free.
 * The promise is what gets held, so concurrent callers share a single in-flight request; a rejected
 * read is dropped so the next caller retries rather than inheriting the failure.
 */
function withNodeMemo(node: AztecNode): AztecNode {
  let cached: { at: number; info: Promise<unknown> } | null = null
  let genesis: Promise<unknown> | null = null

  const getNodeInfo = () => {
    if (cached && Date.now() - cached.at < NODE_INFO_TTL_MS) return cached.info
    const info = node.getNodeInfo()
    cached = { at: Date.now(), info }
    info.catch(() => {
      if (cached?.info === info) cached = null
    })
    return info
  }

  // Options change the block's shape, so only the bare read is held.
  const getBlock = (...args: Parameters<AztecNode["getBlock"]>) => {
    if (args.length !== 1 || args[0] !== BlockNumber.ZERO) return node.getBlock(...args)
    if (genesis) return genesis
    const block = node.getBlock(BlockNumber.ZERO)
    genesis = block
    block.catch(() => {
      if (genesis === block) genesis = null
    })
    return block
  }

  return new Proxy(node, {
    get(target, property) {
      if (property === "getNodeInfo") return getNodeInfo
      if (property === "getBlock") return getBlock
      const value = Reflect.get(target, property)
      // Bind to the target, never the proxy: the client underneath is itself a proxy that
      // synthesizes methods per read, and handing it a different receiver re-enters this trap.
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as AztecNode
}

/**
 * The single node-client factory for the monorepo, so API-key threading lives in one place.
 *
 * It builds a client per call, and who keeps one is the caller's business: a front's composition
 * root builds one and passes it down, a backend that wants several builds several.
 *
 * A node behind an API gateway rejects unauthenticated JSON-RPC with 403; the key rides every
 * request as {@link AZTEC_API_KEY_HEADER}, injected by wrapping the client's fetch. Passing no
 * key produces a plain unauthenticated client, which is what an open node (sandbox) wants.
 * `headers` are sent with every request too, such as the launcher's upstream header.
 */
export function createNode(
  url: string,
  apiKey?: string,
  batchWindowMS?: number,
  headers: Record<string, string> = {},
): AztecNode {
  const extra = { ...headers, ...(apiKey ? { [AZTEC_API_KEY_HEADER]: apiKey } : {}) }
  // A keyed client does not retry; any other keeps the Aztec client's default retries.
  const base: JsonRpcFetch = apiKey ? defaultFetch : makeFetch([1, 2, 3], false)
  const fetch: JsonRpcFetch | undefined = Object.keys(extra).length
    ? (host, body, extraHeaders = {}, noRetry = false) =>
        base(host, body, { ...extraHeaders, ...extra }, noRetry)
    : undefined

  return withNodeMemo(createAztecNodeClient(url, { fetch, batchWindowMS }))
}

/** A node whose log queries can be bound to one isolation group. */
export interface GroupedAztecNode extends AztecNode {
  /**
   * This node, with every tag query sent in `group`. The patched PXE makes one per tagging secret
   * and uses it only for log queries; its other calls are routed as on this node.
   */
  forGroup(group: string): GroupedAztecNode
}

export interface GroupedNodeOptions {
  /** A client whose requests travel as `group` alone, so its batches never mix groups. */
  clientFor: (group: string) => AztecNode
  /** How many buckets leaf, block and tag lookups are spread over. */
  bucketCount?: number
  /**
   * The window over which groups' first requests are spread. When a group sends after being idle
   * for `jitterMs`, its request waits for a random free start slot within the next `jitterMs`, at
   * least {@link MIN_GROUP_GAP_MS} from any other group's start. Requests while the group is busy,
   * or within `jitterMs` of its last answer, are not delayed again.
   */
  jitterMs?: number
  random?: () => number
}

export const SHARED_NODE_GROUP = "shared"
export const DEFAULT_LEAF_BUCKETS = 32
const MAX_GROUP_CLIENTS = 256
/** The least time between two groups' first requests, so the node never sees them as one burst. */
export const MIN_GROUP_GAP_MS = 200

const TREE_NAMES: Record<MerkleTreeId, string> = {
  [MerkleTreeId.NULLIFIER_TREE]: "nullifier",
  [MerkleTreeId.NOTE_HASH_TREE]: "note-hash",
  [MerkleTreeId.PUBLIC_DATA_TREE]: "public-data",
  [MerkleTreeId.L1_TO_L2_MESSAGE_TREE]: "l1-to-l2",
  [MerkleTreeId.ARCHIVE]: "archive",
}

/** FNV-1a: a fixed, local spread of values over buckets. */
function bucketOf(value: string, count: number): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % count
}

type Named = { toString(): string }
type TagEntry = Named | { tag: Named }
type GroupClient = {
  node: AztecNode
  inFlight: number
  idleAt: number
  ready: Promise<void> | undefined
}
type Method = (...args: unknown[]) => Promise<unknown>
/** Each single-group method's group, from its arguments. */
type GroupTable = {
  [M in keyof AztecNode]?: AztecNode[M] extends (...args: infer A) => unknown
    ? (...args: A) => string
    : never
}

/**
 * Sent without a start delay: the active-tab gate checks just before `sendTx`, and a delay would
 * make that check stale.
 */
const UNDELAYED = new Set<string>(["sendTx"])

/**
 * An `AztecNode` that sends each call through the client of the isolation group its method and
 * arguments pick (`groupOf` below), so a node behind per-group Tor circuits cannot link a user's
 * transactions, counterparties and notes. Each tree has its own leaf buckets, so a note hash and
 * its nullifier never share one. Tag queries use the group `forGroup` set, else a
 * `tags:bucket-<n>` group picked by a hash of the tag. Methods not in the table use `shared`. Calls
 * that take many hashes, leaves or tags are split by group, and the answers are put back in order.
 */
export function createGroupedNode({
  clientFor,
  bucketCount = DEFAULT_LEAF_BUCKETS,
  jitterMs = 0,
  random = Math.random,
}: GroupedNodeOptions): GroupedAztecNode {
  const shared = clientFor(SHARED_NODE_GROUP)
  // Insertion order is recency order.
  const clients = new Map<string, GroupClient>()

  const clientOf = (group: string): GroupClient => {
    let client = clients.get(group)
    if (client) clients.delete(group)
    else {
      client = { node: clientFor(group), inFlight: 0, idleAt: 0, ready: undefined }
      if (clients.size >= MAX_GROUP_CLIENTS) clients.delete(clients.keys().next().value!)
    }
    clients.set(group, client)
    return client
  }

  // Start slots already taken by groups waking from idle, counted in units of MIN_GROUP_GAP_MS.
  const taken = new Set<number>()
  const slotDelay = () => {
    const now = Date.now()
    const first = Math.ceil(now / MIN_GROUP_GAP_MS)
    const count = Math.max(1, Math.floor(jitterMs / MIN_GROUP_GAP_MS))
    for (const slot of taken) if (slot < first) taken.delete(slot)
    const free = Array.from({ length: count }, (_, i) => first + i).filter((s) => !taken.has(s))
    let slot = free.length ? free[Math.floor(random() * free.length)]! : first + count
    while (taken.has(slot)) slot++
    taken.add(slot)
    return slot * MIN_GROUP_GAP_MS - now
  }

  const send = <T>(
    group: string,
    call: (node: AztecNode) => Promise<T>,
    { jitter = true } = {},
  ): Promise<T> => {
    if (group === SHARED_NODE_GROUP) return call(shared)
    const client = clientOf(group)
    if (jitterMs <= 0 || !jitter) return call(client.node)
    if (client.inFlight === 0 && Date.now() >= client.idleAt) {
      const delay = slotDelay()
      client.ready = new Promise((resolve) => setTimeout(resolve, delay))
    }
    client.inFlight++
    const settle = () => {
      client.inFlight--
      client.idleAt = Date.now() + jitterMs
    }
    const answer = client.ready!.then(() => call(client.node))
    answer.then(settle, settle)
    return answer
  }

  /** Sends `values` in one call per group and answers in their order. */
  const split = async <V, R>(
    values: readonly V[],
    groupOf: (value: V) => string,
    call: (node: AztecNode, subset: V[]) => Promise<R[]>,
  ): Promise<R[]> => {
    const byGroup = new Map<string, number[]>()
    values.forEach((value, i) => {
      const group = groupOf(value)
      const indexes = byGroup.get(group)
      if (indexes) indexes.push(i)
      else byGroup.set(group, [i])
    })
    const answers = new Array<R>(values.length)
    await Promise.all(
      [...byGroup].map(async ([group, indexes]) => {
        const subset = indexes.map((i) => values[i]!)
        const results = await send(group, (node) => call(node, subset))
        if (results.length !== indexes.length)
          throw new Error(`The node answered ${results.length} results for ${indexes.length}`)
        indexes.forEach((index, k) => (answers[index] = results[k]!))
      }),
    )
    return answers
  }

  const leafGroup = (tree: MerkleTreeId, value: Named) =>
    `leaf:${TREE_NAMES[tree]}:${bucketOf(value.toString(), bucketCount)}`
  const leaf = (tree: MerkleTreeId) => (_block: unknown, value: Named) => leafGroup(tree, value)
  const tx = (txHash: Named) => `tx:${txHash.toString()}`
  const ofTx = (sent: { getTxHash(): Named }) => tx(sent.getTxHash())
  // A block asked for by number or hash may be the block of a user's tx, so it gets a bucket. A
  // tag such as `latest` reveals nothing and goes to `shared`.
  const block = (id: unknown) => {
    if (typeof id === "number") return `block:${id % bucketCount}`
    if (typeof id !== "object" || id === null || "tag" in id) return SHARED_NODE_GROUP
    if ("number" in id && typeof id.number === "number") return `block:${id.number % bucketCount}`
    const named = "hash" in id ? id.hash : "archive" in id ? id.archive : id
    return `block:${bucketOf(String(named), bucketCount)}`
  }
  // One group per contract, so reads of different contracts are never linked. A protocol contract
  // reveals nothing about the user, but its storage slots can name a user's contract (the instance
  // registry's), so `getPublicStorageAt` puts those in leaf buckets.
  const contract = (address: AztecAddress) =>
    isProtocolContract(address) ? SHARED_NODE_GROUP : `contract:${address.toString()}`
  const tagValue = (entry: TagEntry) => ("tag" in entry ? entry.tag : entry).toString()

  const groupOf: GroupTable = {
    simulatePublicCalls: ofTx,
    isValidTx: ofTx,
    sendTx: ofTx,
    getTxReceipt: tx,
    getTxEffect: tx,
    getTxByHash: tx,
    getTxEffectMembershipWitness: tx,
    getL2ToL1MembershipWitness: tx,
    getNullifierMembershipWitness: leaf(MerkleTreeId.NULLIFIER_TREE),
    getLowNullifierMembershipWitness: leaf(MerkleTreeId.NULLIFIER_TREE),
    getNoteHashMembershipWitness: leaf(MerkleTreeId.NOTE_HASH_TREE),
    getL1ToL2MessageMembershipWitness: leaf(MerkleTreeId.L1_TO_L2_MESSAGE_TREE),
    getL1ToL2MessageIndex: (message) => leafGroup(MerkleTreeId.L1_TO_L2_MESSAGE_TREE, message),
    getBlockHashMembershipWitness: leaf(MerkleTreeId.ARCHIVE),
    getBlockHashMembershipWitnessAtArchive: leaf(MerkleTreeId.ARCHIVE),
    getBlock: block,
    getBlockData: block,
    getContract: contract,
    getPublicStorageAt: (_block, address, slot) =>
      isProtocolContract(address)
        ? leafGroup(MerkleTreeId.PUBLIC_DATA_TREE, slot)
        : contract(address),
    getPublicDataWitness: leaf(MerkleTreeId.PUBLIC_DATA_TREE),
  }

  const build = (tagGroup: string | undefined): GroupedAztecNode => {
    const tagsGroupOf = (entry: TagEntry) =>
      tagGroup ?? `tags:bucket-${bucketOf(tagValue(entry), bucketCount)}`

    const splits: Partial<AztecNode> & Pick<GroupedAztecNode, "forGroup"> = {
      forGroup: (group) => build(group),
      // One call per hash: the node answers only the hashes it knows, so answers do not line up.
      getTxsByHash: async (txHashes, options) =>
        (
          await Promise.all(
            txHashes.map((txHash) => send(tx(txHash), (n) => n.getTxsByHash([txHash], options))),
          )
        ).flat(),
      findLeavesIndexes: (block, treeId, leafValues) =>
        split(
          leafValues,
          (value) => leafGroup(treeId, value),
          (n, subset) => n.findLeavesIndexes(block, treeId, subset),
        ),
      getPrivateLogsByTags: (query) =>
        split(query.tags, tagsGroupOf, (n, tags) => n.getPrivateLogsByTags({ ...query, tags })),
      getPublicLogsByTags: (query) =>
        split(query.tags, tagsGroupOf, (n, tags) => n.getPublicLogsByTags({ ...query, tags })),
    }

    return new Proxy(shared, {
      get(target, property) {
        if (Object.hasOwn(splits, property)) return splits[property as keyof typeof splits]
        const route = Object.hasOwn(groupOf, property)
          ? (groupOf[property as keyof GroupTable] as (...args: unknown[]) => string)
          : undefined
        if (route)
          return (...args: unknown[]) =>
            send(route(...args), (n) => (n[property as keyof AztecNode] as Method).apply(n, args), {
              jitter: !UNDELAYED.has(property as string),
            })
        const value = Reflect.get(target, property)
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as GroupedAztecNode
  }

  return build(undefined)
}
