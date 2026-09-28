/**
 * The rollup reads over a real viem client whose transport is a scripted `fetchFn`: the ABI
 * encoding, the EIP-1898 hash pin on every `eth_call`, viem's own retry and error shapes.
 */
import { RollupAbi } from "@aztec/l1-artifacts/RollupAbi"
import {
  BaseError,
  type Hex,
  type PublicClient,
  createPublicClient,
  decodeFunctionData,
  encodeFunctionResult,
  http,
  numberToHex,
} from "viem"
import { describe, expect, it } from "vitest"

import {
  RollupReadError,
  readArchiveAt,
  readL1Block,
  readRollupObservation,
  readRollupStatus,
} from "../../src/node/rollupObservation.js"
import { scriptedRpcFetch, type RpcAnswer, type RpcRequest } from "../utils/scriptedRpc.js"

const ROLLUP = ("0x" + "ab".repeat(20)) as Hex
const BLOCK_HASH = ("0x" + "11".repeat(32)) as Hex
const L1_BLOCK = { number: 100, hash: BLOCK_HASH, timestamp: 1_700_000_000 }
const ZERO = ("0x" + "00".repeat(32)) as Hex
// Mixed case so the reader's lower-casing is observable.
const PROVEN_ARCHIVE = ("0x" + "Aa".repeat(32)) as Hex
const PENDING_ARCHIVE = ("0x" + "Bb".repeat(32)) as Hex
const MY_ARCHIVE = ("0x" + "Cc".repeat(32)) as Hex

type Fn = "status" | "canPruneAtTime" | "archiveAt"
type RpcBlock = { number: Hex; hash: Hex; timestamp: Hex }
type Answer = RpcAnswer

interface Script {
  blocks?: Partial<Record<"latest" | "finalized", RpcBlock | null>>
  /** Per function: one answer, or a queue consumed in order (for retries). */
  calls?: Partial<Record<Fn, Answer | Answer[]>>
}

const rpcBlock = (b: typeof L1_BLOCK): RpcBlock => ({
  number: numberToHex(b.number),
  hash: b.hash,
  timestamp: numberToHex(b.timestamp),
})

const statusResult = (
  values: [bigint, Hex, bigint, Hex, Hex, bigint] = [
    8n,
    PROVEN_ARCHIVE,
    10n,
    PENDING_ARCHIVE,
    MY_ARCHIVE,
    3n,
  ],
) => encodeFunctionResult({ abi: RollupAbi, functionName: "status", result: values })
const boolResult = (v: boolean) =>
  encodeFunctionResult({ abi: RollupAbi, functionName: "canPruneAtTime", result: v })
const rootResult = (v: Hex) =>
  encodeFunctionResult({ abi: RollupAbi, functionName: "archiveAt", result: v })

interface SeenCall {
  fn: Fn
  args: readonly unknown[]
  block: unknown
}

function scriptedFetch(script: Script) {
  const seen: SeenCall[] = []
  const queues = new Map<Fn, Answer[]>()
  const next = (fn: Fn): Answer => {
    const scripted = script.calls?.[fn]
    if (scripted === undefined) throw new Error(`unscripted ${fn}`)
    if (!Array.isArray(scripted)) return scripted
    if (!queues.has(fn)) queues.set(fn, [...scripted])
    const queue = queues.get(fn)!
    const answer = queue.shift()
    if (!answer) throw new Error(`queue for ${fn} exhausted`)
    return answer
  }
  const answerFor = (request: RpcRequest): Answer => {
    if (request.method === "eth_getBlockByNumber") {
      const [tag] = request.params as ["latest" | "finalized", boolean]
      return { result: script.blocks?.[tag] ?? null }
    }
    if (request.method !== "eth_call") throw new Error(`unexpected ${request.method}`)
    const [{ to, data }, block] = request.params as [{ to: Hex; data: Hex }, unknown]
    expect(to.toLowerCase()).toBe(ROLLUP)
    const { functionName, args } = decodeFunctionData({ abi: RollupAbi, data })
    const fn = functionName as Fn
    seen.push({ fn, args: args ?? [], block })
    return next(fn)
  }
  return { fetchFn: scriptedRpcFetch(answerFor), seen }
}

let urlCounter = 0
function realClient(script: Script, { batch = false, retryCount = 0 } = {}) {
  const { fetchFn, seen } = scriptedFetch(script)
  const client = createPublicClient({
    transport: http(`http://127.0.0.1:1/rollup-${urlCounter++}`, {
      fetchFn: fetchFn as unknown as typeof fetch,
      retryCount,
      retryDelay: 1,
      timeout: 5_000,
      batch,
    }),
  }) as PublicClient
  return { client, fetchFn, seen }
}

const PIN = { blockHash: BLOCK_HASH, requireCanonical: true }

const happy: Script = {
  blocks: { latest: rpcBlock(L1_BLOCK), finalized: rpcBlock({ ...L1_BLOCK, number: 90 }) },
  calls: { status: { result: statusResult() }, canPruneAtTime: { result: boolResult(false) } },
}

describe.each([
  ["single requests", false],
  ["batched requests", true],
])("readRollupObservation (%s)", (_label, batch) => {
  it("decodes status and canPruneAtTime, both pinned to the block hash", async () => {
    const { client, seen } = realClient(happy, { batch })
    const observation = await readRollupObservation(client, ROLLUP, {
      l1Block: L1_BLOCK,
      checkpoint: 10,
      slotSeconds: 12,
    })
    expect(observation).toEqual({
      l1Block: L1_BLOCK,
      provenCheckpoint: 8,
      provenArchive: PROVEN_ARCHIVE.toLowerCase(),
      pendingCheckpoint: 10,
      pendingArchive: PENDING_ARCHIVE.toLowerCase(),
      archiveOfCheckpoint: MY_ARCHIVE.toLowerCase(),
      prunable: false,
      effectivePendingCheckpoint: 10,
    })
    expect(seen).toHaveLength(2)
    const status = seen.find((c) => c.fn === "status")!
    const prune = seen.find((c) => c.fn === "canPruneAtTime")!
    expect(status.args).toEqual([10n])
    expect(status.block).toEqual(PIN)
    expect(prune.args).toEqual([BigInt(L1_BLOCK.timestamp + 12)])
    expect(prune.block).toEqual(PIN)
  })

  it("a zero archiveOfMyCheckpoint reads as undefined; prunable moves the effective pending to proven", async () => {
    const { client } = realClient(
      {
        calls: {
          status: { result: statusResult([8n, PROVEN_ARCHIVE, 10n, PENDING_ARCHIVE, ZERO, 3n]) },
          canPruneAtTime: { result: boolResult(true) },
        },
      },
      { batch },
    )
    const observation = await readRollupObservation(client, ROLLUP, {
      l1Block: L1_BLOCK,
      checkpoint: 11,
      slotSeconds: 12,
    })
    expect(observation.archiveOfCheckpoint).toBeUndefined()
    expect(observation.prunable).toBe(true)
    expect(observation.effectivePendingCheckpoint).toBe(8)
  })

  it("an RPC error on a pinned call is a refused pin, never a decoded zero", async () => {
    const { client } = realClient(
      {
        calls: {
          status: { rpcError: { code: -32000, message: "header not found" } },
          canPruneAtTime: { result: boolResult(false) },
        },
      },
      { batch },
    )
    const err = await readRollupObservation(client, ROLLUP, {
      l1Block: L1_BLOCK,
      checkpoint: 10,
      slotSeconds: 12,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err).toMatchObject({ call: "status", pinRefused: true })
    expect(err.cause).toBeInstanceOf(BaseError)
  })

  it("an undecodable answer names the call and is not a refused pin", async () => {
    const { client } = realClient(
      { calls: { status: { result: "0x1234" }, canPruneAtTime: { result: boolResult(false) } } },
      { batch },
    )
    const err = await readRollupObservation(client, ROLLUP, {
      l1Block: L1_BLOCK,
      checkpoint: 10,
      slotSeconds: 12,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err).toMatchObject({ call: "status", pinRefused: false })
    expect(err.cause).toBeDefined()
  })

  it("a transport failure on a pinned call counts as a refused pin with the cause attached", async () => {
    const { client } = realClient(
      {
        calls: {
          status: { throws: new TypeError("Failed to fetch") },
          canPruneAtTime: { result: boolResult(false) },
        },
      },
      { batch },
    )
    const err = await readRollupObservation(client, ROLLUP, {
      l1Block: L1_BLOCK,
      checkpoint: 10,
      slotSeconds: 12,
    }).catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err.pinRefused).toBe(true)
    expect(err.cause).toBeInstanceOf(BaseError)
  })
})

describe("readRollupObservation retries", () => {
  it("a transport retry re-sends the same hash pin", async () => {
    const { client, seen } = realClient(
      {
        calls: {
          status: [{ httpStatus: 503 }, { result: statusResult() }],
          canPruneAtTime: { result: boolResult(false) },
        },
      },
      { retryCount: 1 },
    )
    await readRollupObservation(client, ROLLUP, {
      l1Block: L1_BLOCK,
      checkpoint: 10,
      slotSeconds: 12,
    })
    const statusCalls = seen.filter((c) => c.fn === "status")
    expect(statusCalls).toHaveLength(2)
    for (const c of statusCalls) expect(c.block).toEqual(PIN)
  })
})

describe("readRollupStatus", () => {
  it("issues only status(0), pinned, and drops the genesis archive", async () => {
    const { client, seen } = realClient(happy)
    await expect(readRollupStatus(client, ROLLUP, { l1Block: L1_BLOCK })).resolves.toEqual({
      l1Block: L1_BLOCK,
      provenCheckpoint: 8,
      provenArchive: PROVEN_ARCHIVE.toLowerCase(),
      pendingCheckpoint: 10,
      pendingArchive: PENDING_ARCHIVE.toLowerCase(),
    })
    expect(seen).toEqual([{ fn: "status", args: [0n], block: PIN }])
  })
})

describe("readArchiveAt", () => {
  it("a non-zero root reads as lowercase hex, pinned by hash", async () => {
    const { client, seen } = realClient({
      calls: { archiveAt: { result: rootResult(MY_ARCHIVE) } },
    })
    await expect(readArchiveAt(client, ROLLUP, 7, { l1Block: L1_BLOCK })).resolves.toBe(
      MY_ARCHIVE.toLowerCase(),
    )
    expect(seen).toEqual([{ fn: "archiveAt", args: [7n], block: PIN }])
  })

  it("the zero root reads as undefined", async () => {
    const { client } = realClient({ calls: { archiveAt: { result: rootResult(ZERO) } } })
    await expect(readArchiveAt(client, ROLLUP, 7, { l1Block: L1_BLOCK })).resolves.toBeUndefined()
  })

  it("an RPC error is a refused pin naming archiveAt", async () => {
    const { client } = realClient({
      calls: { archiveAt: { rpcError: { code: -32000, message: "unknown block" } } },
    })
    const err = await readArchiveAt(client, ROLLUP, 7, { l1Block: L1_BLOCK }).catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err).toMatchObject({ call: "archiveAt", pinRefused: true })
  })
})

describe("readL1Block", () => {
  it("latest: number, lowercase hash and timestamp from eth_getBlockByNumber", async () => {
    const upper = { ...L1_BLOCK, hash: BLOCK_HASH.toUpperCase().replace("0X", "0x") as Hex }
    const { client, fetchFn } = realClient({ blocks: { latest: rpcBlock(upper) } })
    await expect(readL1Block(client, "latest")).resolves.toEqual(L1_BLOCK)
    const request = JSON.parse(String(fetchFn.mock.calls[0]![1]!.body)) as RpcRequest
    expect(request.method).toBe("eth_getBlockByNumber")
    expect(request.params).toEqual(["latest", false])
  })

  it("finalized: requests the finalized tag", async () => {
    const { client, fetchFn } = realClient({
      blocks: { finalized: rpcBlock({ ...L1_BLOCK, number: 90 }) },
    })
    await expect(readL1Block(client, "finalized")).resolves.toEqual({ ...L1_BLOCK, number: 90 })
    const request = JSON.parse(String(fetchFn.mock.calls[0]![1]!.body)) as RpcRequest
    expect(request.params).toEqual(["finalized", false])
  })

  it("a provider answering null for the finalized tag is a finalizedBlock read error", async () => {
    const { client } = realClient({ blocks: { finalized: null } })
    const err = await readL1Block(client, "finalized").catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err).toMatchObject({ call: "finalizedBlock", pinRefused: false })
  })

  it("a block without a timestamp is a read error too", async () => {
    const { client } = realClient({
      blocks: { latest: { ...rpcBlock(L1_BLOCK), timestamp: undefined as never } },
    })
    const err = await readL1Block(client, "latest").catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err).toMatchObject({ call: "latestBlock", pinRefused: false })
  })

  it("a transport failure names latestBlock with the cause attached", async () => {
    const { client } = realClient({ calls: {} })
    // No `blocks` scripted: the fetch answers null, which the reader treats as no block.
    const err = await readL1Block(client, "latest").catch((e) => e)
    expect(err).toBeInstanceOf(RollupReadError)
    expect(err.call).toBe("latestBlock")
    expect(err.cause).toBeDefined()
  })
})
