import { createAztecNodeClient, type AztecNode } from "@aztec-labs/aztec.js/node"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { defaultFetch } from "@aztec-labs/foundation/json-rpc/client"
import { isProtocolContract } from "@aztec-labs/protocol-contracts"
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
 */
export function createNode(
  url: string,
  apiKey?: string,
  batchWindowMS?: number,
  route?: NodeRoute,
): AztecNode {
  const keyHeader: Record<string, string> = apiKey ? { [AZTEC_API_KEY_HEADER]: apiKey } : {}
  const fetch: typeof defaultFetch | undefined =
    apiKey || route
      ? async (host, body, extraHeaders = {}, noRetry = false) => {
          const headers = { ...extraHeaders, ...route?.headers, ...keyHeader }
          try {
            return await defaultFetch(`${host}${route?.path ?? ""}`, body, headers, noRetry)
          } catch (error) {
            throw route?.path ? withoutText(error, route.path) : error
          }
        }
      : undefined

  return withNodeMemo(createAztecNodeClient(url, { fetch, batchWindowMS }))
}

/** A suffix every request's URL gets, and headers it carries. Errors name the URL without it. */
export interface NodeRoute {
  path: string
  headers: Record<string, string>
}

function withoutText(error: unknown, text: string): unknown {
  if (error instanceof Error) {
    error.message = error.message.replaceAll(text, "")
    if (error.stack) error.stack = error.stack.replaceAll(text, "")
  }
  return error
}

/** A node whose log queries can be bound to one isolation group. */
export interface GroupedAztecNode extends AztecNode {
  /**
   * This node, with every tag query sent as `group`. The PXE binds one per tagging secret and uses
   * the handle for log queries alone; its other calls route as on this node.
   */
  forGroup(group: string): GroupedAztecNode
}

export interface GroupedNodeOptions {
  /** A client whose requests travel as `group` alone, so its batches never mix groups. */
  clientFor: (group: string) => AztecNode
  /** Leaf buckets per tree. */
  bucketCount?: number
  /**
   * A group's first request after it has been idle this long starts at a random free slot within
   * it, never within {@link MIN_GROUP_GAP_MS} of another group's start. Requests that follow while
   * the group is busy, or within this of its last answer, are not delayed.
   */
  jitterMs?: number
  random?: () => number
}

export const SHARED_NODE_GROUP = "shared"
export const ACCOUNT_NODE_GROUP = "account"
export const DEFAULT_LEAF_BUCKETS = 32
const MAX_GROUP_CLIENTS = 256
/** The least time between two groups' first requests (R5). */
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

/**
 * An `AztecNode` that sends each call through the client of the isolation group its method and
 * arguments name, so a node behind per-group circuits cannot join a user's transactions,
 * counterparties and notes. A transaction's calls go to `tx:<hash>`; each queried leaf to
 * `leaf:<tree>:<bucket>` (block hashes to the archive tree's), with a bucket space per tree so a
 * note hash and its nullifier never share one; public storage and non-protocol instances to
 * `account`; blocks named by number to `block:<n mod buckets>`; tag queries to the group `forGroup`
 * binds, else `tags:bucket-<n>` per tag; everything else to `shared`. Per-leaf and per-tag calls are split and
 * their answers put back in order. Errors never name a group.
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

  // Start slots, in units of the gap, taken by waking groups.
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
  const txGroup = (txHash: Named) => `tx:${txHash.toString()}`
  const blockGroup = (block: unknown) =>
    typeof block === "number" ? `block:${block % bucketCount}` : SHARED_NODE_GROUP
  const tagValue = (entry: TagEntry) => ("tag" in entry ? entry.tag : entry).toString()

  const build = (tagGroup: string | undefined): GroupedAztecNode => {
    const tagsGroupOf = (entry: TagEntry) =>
      tagGroup ?? `tags:bucket-${bucketOf(tagValue(entry), bucketCount)}`

    const routes: Partial<AztecNode> & Pick<GroupedAztecNode, "forGroup"> = {
      forGroup: (group) => build(group),

      simulatePublicCalls: (tx, ...rest) =>
        send(txGroup(tx.getTxHash()), (n) => n.simulatePublicCalls(tx, ...rest)),
      isValidTx: (tx, options) => send(txGroup(tx.getTxHash()), (n) => n.isValidTx(tx, options)),
      // Not delayed: the active-tab gate checks just before the send.
      sendTx: (tx) => send(txGroup(tx.getTxHash()), (n) => n.sendTx(tx), { jitter: false }),
      getTxReceipt: (txHash, options) =>
        send(txGroup(txHash), (n) => n.getTxReceipt(txHash, options)),
      getTxEffect: (txHash) => send(txGroup(txHash), (n) => n.getTxEffect(txHash)),
      getTxByHash: (txHash, options) =>
        send(txGroup(txHash), (n) => n.getTxByHash(txHash, options)),
      // One call per hash: the node answers only the hashes it knows, so answers do not line up.
      getTxsByHash: async (txHashes, options) =>
        (
          await Promise.all(
            txHashes.map((txHash) =>
              send(txGroup(txHash), (n) => n.getTxsByHash([txHash], options)),
            ),
          )
        ).flat(),
      getTxEffectMembershipWitness: (txHash) =>
        send(txGroup(txHash), (n) => n.getTxEffectMembershipWitness(txHash)),
      getL2ToL1MembershipWitness: (txHash, ...rest) =>
        send(txGroup(txHash), (n) => n.getL2ToL1MembershipWitness(txHash, ...rest)),

      findLeavesIndexes: (block, treeId, leafValues) =>
        split(
          leafValues,
          (value) => leafGroup(treeId, value),
          (n, subset) => n.findLeavesIndexes(block, treeId, subset),
        ),
      getNullifierMembershipWitness: (block, nullifier) =>
        send(leafGroup(MerkleTreeId.NULLIFIER_TREE, nullifier), (n) =>
          n.getNullifierMembershipWitness(block, nullifier),
        ),
      getLowNullifierMembershipWitness: (block, nullifier) =>
        send(leafGroup(MerkleTreeId.NULLIFIER_TREE, nullifier), (n) =>
          n.getLowNullifierMembershipWitness(block, nullifier),
        ),
      getNoteHashMembershipWitness: (block, noteHash) =>
        send(leafGroup(MerkleTreeId.NOTE_HASH_TREE, noteHash), (n) =>
          n.getNoteHashMembershipWitness(block, noteHash),
        ),
      getL1ToL2MessageMembershipWitness: (block, message) =>
        send(leafGroup(MerkleTreeId.L1_TO_L2_MESSAGE_TREE, message), (n) =>
          n.getL1ToL2MessageMembershipWitness(block, message),
        ),
      getL1ToL2MessageIndex: (message) =>
        send(leafGroup(MerkleTreeId.L1_TO_L2_MESSAGE_TREE, message), (n) =>
          n.getL1ToL2MessageIndex(message),
        ),

      getBlockHashMembershipWitness: (block, blockHash) =>
        send(leafGroup(MerkleTreeId.ARCHIVE, blockHash), (n) =>
          n.getBlockHashMembershipWitness(block, blockHash),
        ),
      getBlockHashMembershipWitnessAtArchive: (reference, blockHash) =>
        send(leafGroup(MerkleTreeId.ARCHIVE, blockHash), (n) =>
          n.getBlockHashMembershipWitnessAtArchive(reference, blockHash),
        ),

      // A block named by number may be a user's tx's block. Not delayed: the PXE's sync reads them.
      getBlock: (block, options) =>
        send(blockGroup(block), (n) => n.getBlock(block, options), { jitter: false }),
      getBlockData: (block) =>
        send(blockGroup(block), (n) => n.getBlockData(block), { jitter: false }),

      // A protocol contract names no user; any other instance may be the user's own.
      getContract: (address, block) =>
        send(isProtocolContract(address) ? SHARED_NODE_GROUP : ACCOUNT_NODE_GROUP, (n) =>
          n.getContract(address, block),
        ),
      getPublicStorageAt: (block, contract, slot) =>
        send(ACCOUNT_NODE_GROUP, (n) => n.getPublicStorageAt(block, contract, slot)),
      getPublicDataWitness: (block, leafSlot) =>
        send(ACCOUNT_NODE_GROUP, (n) => n.getPublicDataWitness(block, leafSlot)),

      getPrivateLogsByTags: (query) =>
        split(query.tags, tagsGroupOf, (n, tags) => n.getPrivateLogsByTags({ ...query, tags })),
      getPublicLogsByTags: (query) =>
        split(query.tags, tagsGroupOf, (n, tags) => n.getPublicLogsByTags({ ...query, tags })),
    }

    return new Proxy(shared, {
      get(target, property) {
        if (Object.hasOwn(routes, property)) return routes[property as keyof typeof routes]
        const value = Reflect.get(target, property)
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as GroupedAztecNode
  }

  return build(undefined)
}
