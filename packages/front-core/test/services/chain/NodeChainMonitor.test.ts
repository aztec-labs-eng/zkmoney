// @vitest-environment node
import { ARCHIVE_HEIGHT } from "@aztec/constants"
import type { BlockNumber, CheckpointNumber } from "@aztec/foundation/branded-types"
import { BlockHash, type L2Tips } from "@aztec/stdlib/block"
import { BlockHeader } from "@aztec/stdlib/tx"
import { RollupReadError, type L1BlockRef, type RollupObservation } from "@obsidion/sdk"
import { beforeAll, describe, expect, it, vi } from "vitest"

import {
  type ChainMonitorNode,
  type ChainPassResult,
  NodeChainMonitor,
  type NodeChainMonitorDeps,
} from "../../../src/core/services/chain/NodeChainMonitor"
import {
  type ArchiveFixture,
  ZERO_HASH,
  buildArchive,
  randomBlockHash,
} from "../../__test-helpers__/archiveFixture"

const MAX_LEAF = 2 ** ARCHIVE_HEIGHT

/** Eight blocks: checkpoint 1 = 0..3, 2 = 4..5, 3 = 6..7. Blocks 4 and 6 carry real headers. */
let archive: ArchiveFixture
let header4: BlockHeader
let header6: BlockHeader
const checkpoints: Record<number, { startBlock: number; blockCount: number }> = {
  1: { startBlock: 0, blockCount: 4 },
  2: { startBlock: 4, blockCount: 2 },
  3: { startBlock: 6, blockCount: 2 },
}
const checkpointOf = (block: number) => (block < 4 ? 1 : block < 6 ? 2 : 3)

beforeAll(async () => {
  header4 = BlockHeader.random()
  header6 = BlockHeader.random()
  const hashes = Array.from({ length: 8 }, randomBlockHash)
  hashes[4] = (await header4.hash()).toString()
  hashes[6] = (await header6.hash()).toString()
  archive = await buildArchive(hashes)
})

const l1Block = (number: number): L1BlockRef => ({
  number,
  hash: "0x" + number.toString(16).padStart(64, "0"),
  timestamp: 1_700_000_000 + number * 12,
})

function tipsAt({
  Cc = 3,
  Lc = 7,
  Cp = 3,
  Lp = 7,
  proposed = 7,
}: Partial<Record<"Cc" | "Lc" | "Cp" | "Lp" | "proposed", number>> = {}): L2Tips {
  const id = (block: number, checkpoint: number) => ({
    block: { number: block as BlockNumber, hash: archive.hashes[block] ?? randomBlockHash() },
    checkpoint: {
      number: checkpoint as CheckpointNumber,
      hash: "0x" + String(checkpoint).repeat(64).slice(0, 64),
    },
  })
  return {
    proposed: {
      number: proposed as BlockNumber,
      hash: archive.hashes[proposed] ?? randomBlockHash(),
    },
    checkpointed: id(Lc, Cc),
    proven: id(Lp, Cp),
    finalized: id(0, 0),
  }
}

interface Script {
  tips: L2Tips | Error
  slot: number | Error
  latestFails?: boolean
  observation: Partial<RollupObservation> | Error
  /** Failures consumed before the scripted observation answers. */
  observationFailures: unknown[]
  archiveAt: Map<number, string | undefined | Error>
  finalized?: L1BlockRef | Error
  status: { provenCheckpoint: number } | Error
  witnessesThrow?: boolean
}

function harness(overrides: Partial<Script> = {}, deps: Partial<NodeChainMonitorDeps> = {}) {
  const script: Script = {
    tips: tipsAt(),
    slot: 12,
    observation: {},
    observationFailures: [],
    archiveAt: new Map(),
    status: { provenCheckpoint: 3 },
    ...overrides,
  }
  const calls: string[] = []
  const events: string[] = []
  let latestNumber = 100
  const observationOf = (l1: L1BlockRef): RollupObservation => {
    const base = {
      l1Block: l1,
      provenCheckpoint: 3,
      provenArchive: archive.root,
      pendingCheckpoint: 3,
      pendingArchive: archive.root,
      archiveOfCheckpoint: archive.root,
      prunable: false,
      ...(script.observation as Partial<RollupObservation>),
    }
    return {
      ...base,
      effectivePendingCheckpoint: base.prunable ? base.provenCheckpoint : base.pendingCheckpoint,
    }
  }

  const node = {
    getChainTips: vi.fn(async () => {
      calls.push("tips")
      if (script.tips instanceof Error) throw script.tips
      return script.tips
    }),
    getL1Constants: vi.fn(async () => {
      calls.push("constants")
      if (script.slot instanceof Error) throw script.slot
      return { ethereumSlotDuration: script.slot }
    }),
    getBlockHashMembershipWitness: vi.fn(async (reference: BlockNumber, hash: BlockHash) => {
      calls.push(`witness:${reference}`)
      if (script.witnessesThrow) throw new Error("world state gone")
      const index = archive.indexOf(hash.toString())
      return index === undefined ? undefined : archive.witnessFor(index)
    }),
    getCheckpoint: vi.fn(async (n: CheckpointNumber) => {
      calls.push(`checkpoint:${n}`)
      return checkpoints[n] ? { ...checkpoints[n], number: n } : undefined
    }),
    getBlockData: vi.fn(async (n: BlockNumber) => {
      calls.push(`blockData:${n}`)
      const hash = archive.hashes[n]
      if (!hash) return undefined
      const header = n === 4 ? header4 : n === 6 ? header6 : BlockHeader.random()
      return { header, blockHash: BlockHash.fromString(hash), checkpointNumber: checkpointOf(n) }
    }),
  } as unknown as ChainMonitorNode

  const wait = vi.fn(async (_ms: number) => {})
  let clock = 1_000
  const monitor = new NodeChainMonitor({
    node,
    readL1Block: vi.fn(async (tag) => {
      calls.push(tag === "latest" ? "latest" : "finalized")
      if (tag === "latest") {
        if (script.latestFails)
          throw new RollupReadError({
            call: "latestBlock",
            cause: new Error("down"),
            pinRefused: false,
          })
        return l1Block(++latestNumber)
      }
      if (!script.finalized)
        throw new RollupReadError({
          call: "finalizedBlock",
          cause: new Error("no tag"),
          pinRefused: false,
        })
      if (script.finalized instanceof Error) throw script.finalized
      return script.finalized
    }),
    readObservation: vi.fn(async ({ l1Block: l1, checkpoint, slotSeconds }) => {
      calls.push(`observation:${checkpoint}:${slotSeconds}:${l1.number}`)
      const failure = script.observationFailures.shift()
      if (failure) throw failure
      if (script.observation instanceof Error) throw script.observation
      return observationOf(l1)
    }),
    readStatus: vi.fn(async ({ l1Block: l1 }) => {
      calls.push(`status:${l1.number}`)
      if (script.status instanceof Error) throw script.status
      return {
        l1Block: l1,
        provenArchive: archive.root,
        pendingCheckpoint: 3,
        pendingArchive: archive.root,
        ...script.status,
      }
    }),
    readArchiveAt: vi.fn(async (checkpoint, { l1Block: l1 }) => {
      calls.push(`archiveAt:${checkpoint}:${l1.number}`)
      const answer = script.archiveAt.get(checkpoint)
      if (answer instanceof Error) throw answer
      return answer
    }),
    confirmDelayMs: 20_000,
    retries: 2,
    retryDelayMs: 2_000,
    finalityIntervalMs: 600_000,
    now: () => clock,
    wait,
    onEvent: (phase, outcome) => events.push(`${phase}:${outcome}`),
    lagThreshold: 3,
    ...deps,
  })
  return {
    monitor,
    script,
    calls,
    events,
    wait,
    node,
    advance: (ms: number) => {
      clock += ms
    },
    run: (phase: "boot" | "periodic" | "reorg" = "boot") => monitor.runPass({ phase }),
  }
}

const refusedPin = () =>
  new RollupReadError({ call: "status", cause: new Error("unknown block"), pinRefused: true })
const passOf = (result: ChainPassResult) => {
  if (result.kind !== "ok" && result.kind !== "behind")
    throw new Error(`expected a pass, got ${result.kind}`)
  return result.pass
}

describe("NodeChainMonitor passes", () => {
  it("a verified pass exposes the tips, the observation and the anchor, proven at Lc + 1", async () => {
    const h = harness()
    const result = await h.run()
    expect(result.kind).toBe("ok")
    const pass = passOf(result)
    expect(pass.anchor).toMatchObject({
      checkpoint: 3,
      lastLeaf: 7,
      root: archive.root,
      atPendingTip: true,
      provenBlock: 7,
    })
    expect(pass.laggingRaw).toBe(false)
    expect(pass.nodeProposedBlock).toBe(7)
    expect(h.calls.filter((c) => c.startsWith("witness"))).toEqual(["witness:8"])
    expect(h.monitor.snapshot()).toBe(pass)
    expect(h.events).toEqual([])
  })

  it("a refused pin is retried with a freshly read latest block, then counts as an L1 failure", async () => {
    const h = harness({ observationFailures: [refusedPin(), refusedPin(), refusedPin()] })
    const result = await h.run()
    expect(result).toMatchObject({ kind: "unknown", source: "l1" })
    expect(h.calls.filter((c) => c === "latest")).toHaveLength(3)
    expect(h.calls.filter((c) => c.startsWith("observation")).map((c) => c.split(":")[3])).toEqual([
      "101",
      "102",
      "103",
    ])
    expect(h.wait.mock.calls).toEqual([[2_000], [2_000]])
    expect(h.events).toEqual(["boot:l1_unavailable"])
    expect(h.monitor.snapshot()).toBeUndefined()
  })

  it("a retry that succeeds produces a pass", async () => {
    const h = harness({ observationFailures: [refusedPin()] })
    expect((await h.run()).kind).toBe("ok")
    expect(h.wait).toHaveBeenCalledTimes(1)
  })

  it("a latest-block failure or a non-pin observation failure is an L1 failure without retries", async () => {
    const down = harness({ latestFails: true })
    expect(await down.run()).toMatchObject({ kind: "unknown", source: "l1" })
    expect(down.wait).not.toHaveBeenCalled()

    const undecodable = harness({
      observation: new RollupReadError({
        call: "status",
        cause: new Error("0x"),
        pinRefused: false,
      }),
    })
    expect(await undecodable.run()).toMatchObject({ kind: "unknown", source: "l1" })
    expect(undecodable.wait).not.toHaveBeenCalled()
  })

  it("the slot duration is read once per monitor, again after a failure: a throw is a node failure, a huge value is clamped, a fraction is a node failure with no observation", async () => {
    const throwing = harness({ slot: new Error("rpc down") })
    expect(await throwing.run()).toMatchObject({ kind: "unknown", source: "node" })
    expect(throwing.events).toEqual(["boot:node_unreachable"])
    await throwing.run()
    expect(throwing.calls.filter((c) => c === "constants")).toHaveLength(2)

    const huge = harness({ slot: 1_000_000 })
    expect((await huge.run()).kind).toBe("ok")
    expect(huge.calls.find((c) => c.startsWith("observation"))).toBe("observation:3:60:101")
    await huge.run()
    expect(huge.calls.filter((c) => c === "constants")).toHaveLength(1)

    for (const slot of [1.5, NaN, Infinity]) {
      const h = harness({ slot })
      expect(await h.run()).toMatchObject({ kind: "unknown", source: "node" })
      expect(h.events).toEqual(["boot:node_unreachable"])
      expect(h.calls.some((c) => c.startsWith("observation"))).toBe(false)
    }
  })

  it("ahead once then level is ok after one wait; ahead twice is a refusal that latches", async () => {
    const once = harness({ observation: { pendingCheckpoint: 2 } })
    once.wait.mockImplementationOnce(async () => {
      once.script.observation = {}
    })
    expect((await once.run()).kind).toBe("ok")
    expect(once.wait.mock.calls).toEqual([[20_000]])
    expect(once.events).toEqual(["boot:ahead"])

    const twice = harness({ observation: { pendingCheckpoint: 2 } })
    const result = await twice.run("periodic")
    expect(result).toMatchObject({
      kind: "disagrees",
      reason: { field: "checkpointed", expected: 2, got: 3 },
    })
    expect(twice.monitor.snapshot()).toBeUndefined()
    expect(twice.events).toEqual(["periodic:ahead", "periodic:refused"])
    expect(twice.monitor.getState().status).toBe("disagrees")

    twice.script.observation = {}
    const later = await twice.run("periodic")
    expect(later.kind).toBe("disagrees")
    expect(twice.calls.filter((c) => c === "tips")).toHaveLength(2)
  })

  it("a proof mismatch once then verified is ok; twice is an archive refusal", async () => {
    const once = harness({ observation: { archiveOfCheckpoint: randomBlockHash() } })
    once.wait.mockImplementationOnce(async () => {
      once.script.observation = {}
    })
    expect((await once.run()).kind).toBe("ok")
    expect(once.events).toEqual(["boot:archive_mismatch"])

    const twice = harness({ observation: { archiveOfCheckpoint: randomBlockHash() } })
    expect(await twice.run()).toMatchObject({ kind: "disagrees", reason: { field: "archive" } })
    expect(twice.events).toEqual(["boot:archive_mismatch", "boot:refused"])
  })

  it("disposed during the confirm wait: unknown without a second reading; a second reading that fails is unknown, not a refusal", async () => {
    const disposed = harness({ observation: { pendingCheckpoint: 2 } })
    disposed.wait.mockImplementationOnce(async () => {
      void disposed.monitor.dispose()
    })
    expect(await disposed.run()).toMatchObject({ kind: "unknown", source: "node" })
    expect(disposed.calls.filter((c) => c === "tips")).toHaveLength(1)
    expect(disposed.monitor.getState()).toMatchObject({ status: "unknown", disposed: true })

    const failing = harness({ observation: { pendingCheckpoint: 2 } })
    failing.wait.mockImplementationOnce(async () => {
      failing.script.tips = new Error("node down")
    })
    expect(await failing.run()).toMatchObject({ kind: "unknown", source: "node" })
    expect(failing.monitor.getState().status).toBe("unknown")
    expect(failing.events).toEqual(["boot:ahead", "boot:node_unreachable"])
  })

  it("dispose resolves once the pass in flight has finished", async () => {
    const h = harness()
    let release!: (tips: L2Tips) => void
    ;(h.node.getChainTips as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise<L2Tips>((resolve) => (release = resolve)),
    )
    const running = h.run()
    let done = false
    const disposing = h.monitor.dispose().then(() => {
      done = true
    })
    await Promise.resolve()
    expect(done).toBe(false)
    release(tipsAt())
    await disposing
    expect(done).toBe(true)
    expect((await running).kind).toBe("ok")
  })

  it("a node read that never answers ends the pass as a node failure, and the next pass reads afresh", async () => {
    vi.useFakeTimers()
    try {
      const h = harness()
      ;(h.node.getChainTips as ReturnType<typeof vi.fn>).mockImplementationOnce(
        () => new Promise<L2Tips>(() => {}),
      )
      const stuck = h.run()
      const joined = h.run("reorg")
      await vi.advanceTimersByTimeAsync(30_000)
      expect(await stuck).toMatchObject({ kind: "unknown", source: "node" })
      expect(await joined).toBe(await stuck)
      expect(passOf(await h.run("periodic")).verdict).toBe("ok")
      expect(h.node.getChainTips).toHaveBeenCalledTimes(2)
      expect(h.events).toEqual(["boot:node_unreachable"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("a binding read that never answers rejects instead of hanging the walk", async () => {
    vi.useFakeTimers()
    try {
      const h = harness({ archiveAt: new Map([[2, archive.root]]) })
      const pass = passOf(await h.run())
      ;(h.node.getBlockData as ReturnType<typeof vi.fn>).mockImplementationOnce(
        () => new Promise(() => {}),
      )
      const binding = pass.bindAtOwnCheckpoint({ number: 5, hash: archive.hashes[5]! })
      const settled = expect(binding).rejects.toThrow("getBlockData did not answer")
      await vi.advanceTimersByTimeAsync(30_000)
      await settled
    } finally {
      vi.useRealTimers()
    }
  })

  it("re-proves the anchor only when the tips, an L1 number or an L1 archive root changed", async () => {
    const h = harness()
    await h.run()
    const witnesses = () => h.calls.filter((c) => c.startsWith("witness")).length
    expect(witnesses()).toBe(1)
    await h.run("periodic")
    expect(witnesses()).toBe(1)
    h.script.observation = { pendingArchive: randomBlockHash() }
    await h.run("periodic")
    expect(witnesses()).toBe(2)
    h.script.tips = tipsAt({ proposed: 7 })
    await h.run("periodic")
    expect(witnesses()).toBe(2)
  })

  it("an L1 rollback that changes provenArchive re-pins the proven block on the next pass", async () => {
    const h = harness({
      tips: tipsAt({ Cp: 2, Lp: 5 }),
      observation: { provenCheckpoint: 2, provenArchive: header6.lastArchive.root.toString() },
    })
    expect(passOf(await h.run()).anchor.provenBlock).toBe(5)
    h.script.tips = tipsAt({ Cp: 1, Lp: 3 })
    h.script.observation = {
      provenCheckpoint: 1,
      provenArchive: header4.lastArchive.root.toString(),
    }
    expect(passOf(await h.run("periodic")).anchor.provenBlock).toBe(3)
  })

  it("node failures clear the snapshot and keep the verdict", async () => {
    const h = harness({ observation: { pendingCheckpoint: 6 } })
    expect((await h.run()).kind).toBe("behind")
    h.script.tips = new Error("tips down")
    expect(await h.run("periodic")).toMatchObject({ kind: "unknown", source: "node" })
    expect(h.monitor.snapshot()).toBeUndefined()
    expect(h.monitor.getState()).toMatchObject({ status: "behind", behindBy: 3 })

    h.script.tips = tipsAt()
    h.script.witnessesThrow = true
    h.script.observation = { pendingArchive: randomBlockHash() }
    expect(await h.run("periodic")).toMatchObject({ kind: "unknown", source: "node" })
    expect(h.events).toEqual([
      "boot:behind",
      "periodic:node_unreachable",
      "periodic:node_unreachable",
    ])
  })

  it("two concurrent runPass calls perform one read sequence and resolve to the same result", async () => {
    const h = harness({ observation: { pendingCheckpoint: 2 } })
    h.wait.mockImplementationOnce(async () => {
      h.script.observation = {}
    })
    const a = h.run()
    const b = h.run("periodic")
    const [ra, rb] = await Promise.all([a, b])
    expect(ra).toBe(rb)
    expect(h.calls.filter((c) => c === "tips")).toHaveLength(2)
    expect(h.wait).toHaveBeenCalledTimes(1)
  })

  it("a pass's readers stay pinned to its own L1 block after a newer pass", async () => {
    const h = harness({ archiveAt: new Map([[2, archive.root]]) })
    const first = passOf(await h.run())
    await h.run("periodic")
    await first.archiveAt(2)
    expect(h.calls.at(-1)).toBe("archiveAt:2:101")
  })

  it("bindAtOwnCheckpoint proves at the block's own checkpoint, bindUnderAnchor under the anchor", async () => {
    const h = harness({ archiveAt: new Map([[2, archive.root]]) })
    const pass = passOf(await h.run())
    const block = { number: 5, hash: archive.hashes[5]! }
    await expect(pass.bindAtOwnCheckpoint(block)).resolves.toEqual({
      number: 2,
      archive: archive.root,
    })
    expect(h.calls.slice(-4)).toEqual([
      "blockData:5",
      "checkpoint:2",
      "archiveAt:2:101",
      "witness:6",
    ])
    await expect(pass.bindUnderAnchor(block)).resolves.toEqual({ number: 3, archive: archive.root })
    expect(h.calls.at(-1)).toBe("witness:8")

    h.script.archiveAt.set(2, undefined)
    await expect(pass.bindAtOwnCheckpoint(block)).resolves.toBeUndefined()
    await expect(
      pass.bindUnderAnchor({ number: 5, hash: randomBlockHash() }),
    ).resolves.toBeUndefined()
  })

  it("never binds the empty leaf or an out-of-range block", async () => {
    const h = harness({ archiveAt: new Map([[3, archive.root]]) })
    const pass = passOf(await h.run())
    const before = h.calls.length
    await expect(pass.bindUnderAnchor({ number: 8, hash: ZERO_HASH })).resolves.toBeUndefined()
    await expect(pass.bindAtOwnCheckpoint({ number: 8, hash: ZERO_HASH })).resolves.toBeUndefined()
    await expect(
      pass.bindUnderAnchor({ number: 5 + MAX_LEAF, hash: archive.hashes[5]! }),
    ).resolves.toBeUndefined()
    await expect(
      pass.bindAtOwnCheckpoint({ number: 5 + MAX_LEAF, hash: archive.hashes[5]! }),
    ).resolves.toBeUndefined()
    expect(h.calls.slice(before).filter((c) => c.startsWith("witness"))).toEqual([])
  })

  it("a disposed monitor resolves unknown without reads", async () => {
    const h = harness()
    h.monitor.dispose()
    expect(await h.run()).toMatchObject({ kind: "unknown" })
    expect(h.calls).toEqual([])
  })

  it("behind then ok reaches subscribers, and the behind event fires once per episode", async () => {
    const h = harness({ observation: { pendingCheckpoint: 6 } })
    const seen: string[] = []
    h.monitor.subscribe((state) => seen.push(`${state.status}:${state.behindBy ?? ""}`))
    await h.run()
    await h.run("periodic")
    h.script.observation = {}
    await h.run("periodic")
    expect(seen).toEqual(["behind:3", "behind:3", "ok:"])
    expect(h.events).toEqual(["boot:behind"])
  })
})

describe("NodeChainMonitor finality observation", () => {
  it("reads the finalized block and status(0) pinned to it, nothing from the node, and caches it for the interval", async () => {
    const h = harness({
      finalized: l1Block(90),
      status: { provenCheckpoint: 2 },
      archiveAt: new Map([[2, archive.root]]),
    })
    const first = await h.monitor.finalityObservation()
    expect(first).toMatchObject({ l1Block: { number: 90 }, provenCheckpoint: 2 })
    expect(h.calls).toEqual(["finalized", "status:90"])
    await first!.archiveAt(2)
    expect(h.calls.at(-1)).toBe("archiveAt:2:90")

    h.advance(1_000)
    expect(await h.monitor.finalityObservation()).toBe(first)
    expect(h.calls.filter((c) => c === "finalized")).toHaveLength(1)

    h.advance(600_000)
    const second = await h.monitor.finalityObservation()
    expect(second).not.toBe(first)
    expect(h.calls.filter((c) => c === "finalized")).toHaveLength(2)
  })

  it("a provider without the finalized tag yields undefined, keeps the previous observation, and is not asked again before the interval", async () => {
    const h = harness({ finalized: l1Block(90) })
    const first = await h.monitor.finalityObservation()
    h.advance(600_000)
    h.script.finalized = undefined
    expect(await h.monitor.finalityObservation()).toBeUndefined()
    expect(h.monitor.getState().lastFinality).toBe(first)
    const reads = h.calls.filter((c) => c === "finalized").length
    h.advance(30_000)
    expect(await h.monitor.finalityObservation()).toBeUndefined()
    expect(h.calls.filter((c) => c === "finalized")).toHaveLength(reads)
    h.advance(600_000)
    h.script.finalized = l1Block(120)
    expect(await h.monitor.finalityObservation()).toMatchObject({ l1Block: { number: 120 } })
    expect(h.calls.filter((c) => c === "finalized")).toHaveLength(reads + 1)
  })

  it("leaves the verdict, the anchor and the snapshot untouched however far behind L1's finalized state is", async () => {
    const h = harness({ finalized: l1Block(90), status: { provenCheckpoint: 0 } })
    const pass = passOf(await h.run())
    const observation = await h.monitor.finalityObservation()
    expect(observation?.provenCheckpoint).toBe(0)
    expect(h.monitor.snapshot()).toBe(pass)
    expect(h.monitor.getState().status).toBe("ok")
    expect(h.calls.filter((c) => c === "tips")).toHaveLength(1)
  })
})
