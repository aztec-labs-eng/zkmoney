// The rollup's chain state as L1 holds it: `status`, `canPruneAtTime` and `archiveAt` on the pinned
// rollup contract, every read an `eth_call` pinned to one L1 block hash (EIP-1898, `requireCanonical`)
// so a replica that lacks that block, or on which it is no longer canonical, refuses instead of
// answering for another fork. The wallet judges the node against these; the node is never the source.
import { RollupAbi } from "@aztec/l1-artifacts/RollupAbi"
import { type Hex, type PublicClient, decodeFunctionResult, encodeFunctionData } from "viem"

export type RollupReadCall =
  | "latestBlock"
  | "finalizedBlock"
  | "status"
  | "canPruneAtTime"
  | "archiveAt"

/** How often an observation whose pin was refused is retried as a whole, and how long apart. */
export const L1_OBSERVATION_RETRIES = 2
export const L1_OBSERVATION_RETRY_MS = 2_000

const ZERO_ROOT = ("0x" + "00".repeat(32)) as Hex

/** An L1 block an observation is pinned to. */
export interface L1BlockRef {
  number: number
  hash: Hex
  /** Seconds. */
  timestamp: number
}

export interface RollupStatus {
  l1Block: L1BlockRef
  provenCheckpoint: number
  /** Lowercase hex. */
  provenArchive: Hex
  pendingCheckpoint: number
  pendingArchive: Hex
}

export interface RollupObservation extends RollupStatus {
  /** `archiveAt(checkpoint)` from the same call; undefined when L1 has no such checkpoint. */
  archiveOfCheckpoint: Hex | undefined
  /** The unproven pending checkpoints can be pruned one slot from now. */
  prunable: boolean
  /** The proven checkpoint while a prune is due, the pending one otherwise. */
  effectivePendingCheckpoint: number
}

/**
 * A rollup read yielded nothing usable. `pinRefused` marks an RPC error on a hash-pinned call (unknown
 * or non-canonical block, or a provider that rejects the EIP-1898 object): the caller re-pins and
 * retries. A refused pin is never decoded as a zero archive.
 */
export class RollupReadError extends Error {
  readonly call: RollupReadCall
  readonly pinRefused: boolean

  constructor({
    call,
    cause,
    pinRefused,
  }: {
    call: RollupReadCall
    cause: unknown
    pinRefused: boolean
  }) {
    super(`L1 rollup read failed at ${call}`, { cause })
    this.name = "RollupReadError"
    this.call = call
    this.pinRefused = pinRefused
    Object.setPrototypeOf(this, RollupReadError.prototype)
  }
}

type RpcBlock = { number: Hex; hash: Hex; timestamp: Hex } | null

/** The L1 block for a tag: number, hash and timestamp. A provider without the tag answers null, a read error. */
export async function readL1Block(
  client: PublicClient,
  tag: "latest" | "finalized",
): Promise<L1BlockRef> {
  const call: RollupReadCall = tag === "latest" ? "latestBlock" : "finalizedBlock"
  let block: RpcBlock
  try {
    block = (await client.request({
      method: "eth_getBlockByNumber",
      params: [tag, false],
    })) as RpcBlock
  } catch (cause) {
    throw new RollupReadError({ call, cause, pinRefused: false })
  }
  if (
    !block ||
    typeof block.hash !== "string" ||
    typeof block.number !== "string" ||
    typeof block.timestamp !== "string"
  ) {
    throw new RollupReadError({ call, cause: new Error(`no ${tag} block`), pinRefused: false })
  }
  return {
    number: Number(BigInt(block.number)),
    hash: block.hash.toLowerCase() as Hex,
    timestamp: Number(BigInt(block.timestamp)),
  }
}

/** One `eth_call` on the rollup, pinned to `l1Block.hash`. A thrown RPC error counts as a refused pin. */
async function pinnedCall<T>(
  client: PublicClient,
  rollupAddress: Hex,
  l1Block: L1BlockRef,
  call: RollupReadCall,
  data: Hex,
  decode: (answer: Hex) => T,
): Promise<T> {
  let answer: Hex
  try {
    answer = await client.request({
      method: "eth_call",
      params: [
        { to: rollupAddress, data },
        { blockHash: l1Block.hash, requireCanonical: true },
      ],
    })
  } catch (cause) {
    throw new RollupReadError({ call, cause, pinRefused: true })
  }
  try {
    return decode(answer)
  } catch (cause) {
    throw new RollupReadError({ call, cause, pinRefused: false })
  }
}

const abi = RollupAbi
const statusCall = (checkpoint: number) => ({
  data: encodeFunctionData({ abi, functionName: "status", args: [BigInt(checkpoint)] }),
  decode: (answer: Hex) => decodeFunctionResult({ abi, functionName: "status", data: answer }),
})
const canPruneAtTimeCall = (timestamp: number) => ({
  data: encodeFunctionData({ abi, functionName: "canPruneAtTime", args: [BigInt(timestamp)] }),
  decode: (answer: Hex) =>
    decodeFunctionResult({ abi, functionName: "canPruneAtTime", data: answer }),
})
const archiveAtCall = (checkpoint: number) => ({
  data: encodeFunctionData({ abi, functionName: "archiveAt", args: [BigInt(checkpoint)] }),
  decode: (answer: Hex) => decodeFunctionResult({ abi, functionName: "archiveAt", data: answer }),
})

const toNumber = (value: bigint) => Number(value)
const toRoot = (value: Hex) => value.toLowerCase() as Hex
const nonZeroRoot = (value: Hex) => (toRoot(value) === ZERO_ROOT ? undefined : toRoot(value))

function decodeStatus(
  l1Block: L1BlockRef,
  tuple: readonly [bigint, Hex, bigint, Hex, Hex, bigint],
) {
  const [provenCheckpoint, provenArchive, pendingCheckpoint, pendingArchive, archiveOfCheckpoint] =
    tuple
  return {
    l1Block,
    provenCheckpoint: toNumber(provenCheckpoint),
    provenArchive: toRoot(provenArchive),
    pendingCheckpoint: toNumber(pendingCheckpoint),
    pendingArchive: toRoot(pendingArchive),
    archiveOfCheckpoint: nonZeroRoot(archiveOfCheckpoint),
  }
}

/**
 * `status(checkpoint)` and `canPruneAtTime(timestamp + slotSeconds)` pinned to `l1Block`, issued in
 * the same tick so a batching transport sends them together (correctness does not depend on it).
 */
export async function readRollupObservation(
  client: PublicClient,
  rollupAddress: Hex,
  {
    l1Block,
    checkpoint,
    slotSeconds,
  }: { l1Block: L1BlockRef; checkpoint: number; slotSeconds: number },
): Promise<RollupObservation> {
  const status = statusCall(checkpoint)
  const prune = canPruneAtTimeCall(l1Block.timestamp + slotSeconds)
  const [tuple, prunable] = await Promise.all([
    pinnedCall(client, rollupAddress, l1Block, "status", status.data, status.decode),
    pinnedCall(client, rollupAddress, l1Block, "canPruneAtTime", prune.data, prune.decode),
  ])
  const decoded = decodeStatus(l1Block, tuple)
  return {
    ...decoded,
    prunable,
    effectivePendingCheckpoint: prunable ? decoded.provenCheckpoint : decoded.pendingCheckpoint,
  }
}

/** `status(0)` alone, pinned to `l1Block`: the finality observation's read. */
export async function readRollupStatus(
  client: PublicClient,
  rollupAddress: Hex,
  { l1Block }: { l1Block: L1BlockRef },
): Promise<RollupStatus> {
  const status = statusCall(0)
  const tuple = await pinnedCall(
    client,
    rollupAddress,
    l1Block,
    "status",
    status.data,
    status.decode,
  )
  const { archiveOfCheckpoint: _genesis, ...rest } = decodeStatus(l1Block, tuple)
  return rest
}

/** `archiveAt(checkpoint)` pinned to `l1Block`; undefined when L1 holds no such checkpoint. */
export async function readArchiveAt(
  client: PublicClient,
  rollupAddress: Hex,
  checkpoint: number,
  { l1Block }: { l1Block: L1BlockRef },
): Promise<Hex | undefined> {
  const archive = archiveAtCall(checkpoint)
  const root = await pinnedCall(
    client,
    rollupAddress,
    l1Block,
    "archiveAt",
    archive.data,
    archive.decode,
  )
  return nonZeroRoot(root)
}
