// One pass judges the node's chain against L1: tips from the node, one observation pinned to an L1
// block hash, the archive anchor re-proven whenever what it verifies changed. A disagreement needs a
// second reading to become a refusal, which latches. The monitor owns no timer; boot, the periodic
// mount and the reorg monitor call `runPass`, single-flight. A verified pass is an immutable snapshot
// whose readers stay pinned to that pass's L1 block, so a walk decides on one consistent observation.

import { BlockNumber, CheckpointNumber } from "@aztec/foundation/branded-types"
import type { L2Tips } from "@aztec/stdlib/block"
import type { AztecNode } from "@aztec/stdlib/interfaces/client"
import {
  L1_OBSERVATION_RETRIES,
  L1_OBSERVATION_RETRY_MS,
  RollupReadError,
  type L1BlockRef,
  type RollupObservation,
  type RollupStatus,
} from "@obsidion/sdk"
import {
  type BlockRef,
  type ChainAnchor,
  type ChainAnchorNode,
  isValidLeafIndex,
  proveBlockUnderArchive,
  verifyChainAnchor,
} from "./chainAnchor"
import {
  CHAIN_AHEAD_CONFIRM_MS,
  ChainMismatchError,
  FINALITY_PASS_MS,
  NODE_LAG_CHECKPOINTS,
  NODE_READ_TIMEOUT_MS,
  SLOT_SECONDS_MAX,
  judgeChainTips,
  rawLag,
} from "./nodeChain"

export type ChainCheckPhase = "boot" | "periodic" | "reorg"
export type ChainCheckOutcome =
  | "behind"
  | "ahead"
  | "archive_mismatch"
  | "refused"
  | "l1_unavailable"
  | "node_unreachable"
  | "prune_vetoed"
  | "evidence_lost"
  | "prune_unknown"

export type ChainMonitorNode = ChainAnchorNode & Pick<AztecNode, "getChainTips" | "getL1Constants">

/** A block proven a leaf of L1's archive for checkpoint `number`. */
export interface BlockBinding {
  number: number
  archive: string
}

/** A verified pass: every reader is pinned to this pass's L1 block and anchor. */
export interface ChainPass {
  readonly takenAt: number
  readonly verdict: "ok" | "behind"
  readonly behindBy: number
  /** Lag by the raw pending checkpoint, the measure the reorg gate holds on. */
  readonly laggingRaw: boolean
  readonly nodeProposedBlock: number
  readonly tips: L2Tips
  readonly observation: RollupObservation
  readonly anchor: ChainAnchor
  archiveAt(checkpoint: number): Promise<string | undefined>
  /** Prove the block at its own checkpoint (node-claimed) under L1's archive for it. Node errors propagate. */
  bindAtOwnCheckpoint(block: BlockRef): Promise<BlockBinding | undefined>
  /** Prove the block under this pass's anchor. Node errors propagate. */
  bindUnderAnchor(block: BlockRef): Promise<BlockBinding | undefined>
}

/** L1's finalized state, read from nothing but L1. */
export interface FinalityObservation {
  readonly takenAt: number
  readonly l1Block: L1BlockRef
  readonly provenCheckpoint: number
  archiveAt(checkpoint: number): Promise<string | undefined>
}

export type ChainPassResult =
  | { kind: "ok" | "behind"; pass: ChainPass }
  | { kind: "disagrees"; reason: ChainMismatchError }
  | { kind: "unknown"; source: "l1" | "node"; cause: unknown }

export interface NodeChainState {
  status: "unknown" | "ok" | "behind" | "disagrees"
  lastPass?: ChainPass
  lastFinality?: FinalityObservation
  behindBy?: number
  reason?: ChainMismatchError
  disposed: boolean
}

export type NodeChainListener = (state: NodeChainState) => void

export interface NodeChainMonitorDeps {
  node: ChainMonitorNode
  readL1Block(tag: "latest" | "finalized"): Promise<L1BlockRef>
  readObservation(args: {
    l1Block: L1BlockRef
    checkpoint: number
    slotSeconds: number
  }): Promise<RollupObservation>
  readStatus(args: { l1Block: L1BlockRef }): Promise<RollupStatus>
  readArchiveAt(checkpoint: number, args: { l1Block: L1BlockRef }): Promise<string | undefined>
  lagThreshold?: number
  confirmDelayMs?: number
  retries?: number
  retryDelayMs?: number
  finalityIntervalMs?: number
  nodeReadTimeoutMs?: number
  now?: () => number
  wait?: (ms: number) => Promise<void>
  onEvent?: (phase: ChainCheckPhase, outcome: ChainCheckOutcome) => void
}

type Attempt =
  | {
      kind: "ok" | "behind"
      behindBy: number
      tips: L2Tips
      observation: RollupObservation
      anchor: ChainAnchor
      l1Block: L1BlockRef
    }
  | { kind: "ahead"; field: "checkpointed" | "proven"; expected: number; got: number }
  | { kind: "mismatch"; expected: string; got: string }
  | { kind: "unknown"; source: "l1" | "node"; cause: unknown }

const defaultWait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Rejects once `ms` pass; the read's own late answer is then ignored. */
function withinTimeout<T>(read: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer in ${ms} ms`)), ms)
    read.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/** What the anchor verifies; the proofs re-run when any of it changes. */
function anchorKey(tips: L2Tips, observation: RollupObservation): string {
  return [
    tips.checkpointed.block.number,
    tips.checkpointed.block.hash,
    tips.checkpointed.checkpoint.number,
    tips.proven.block.number,
    tips.proven.block.hash,
    tips.proven.checkpoint.number,
    observation.pendingCheckpoint,
    observation.provenCheckpoint,
    observation.pendingArchive,
    observation.provenArchive,
    observation.archiveOfCheckpoint ?? "",
  ].join("|")
}

export class NodeChainMonitor {
  private readonly deps: NodeChainMonitorDeps
  private readonly lagThreshold: number
  private readonly confirmDelayMs: number
  private readonly retries: number
  private readonly retryDelayMs: number
  private readonly finalityIntervalMs: number
  private readonly nodeReadTimeoutMs: number
  private readonly now: () => number
  private readonly wait: (ms: number) => Promise<void>
  private readonly listeners = new Set<NodeChainListener>()

  private state: NodeChainState = { status: "unknown", disposed: false }
  private inFlight: Promise<ChainPassResult> | undefined
  private finalityInFlight: Promise<FinalityObservation | undefined> | undefined
  private finalityFailedAt: number | undefined
  private anchorCache: { key: string; anchor: ChainAnchor } | undefined
  /** The node's L1 slot duration, clamped; a constant, so read once. */
  private slotSeconds: number | undefined

  constructor(deps: NodeChainMonitorDeps) {
    this.deps = deps
    this.lagThreshold = deps.lagThreshold ?? NODE_LAG_CHECKPOINTS
    this.confirmDelayMs = deps.confirmDelayMs ?? CHAIN_AHEAD_CONFIRM_MS
    this.retries = deps.retries ?? L1_OBSERVATION_RETRIES
    this.retryDelayMs = deps.retryDelayMs ?? L1_OBSERVATION_RETRY_MS
    this.finalityIntervalMs = deps.finalityIntervalMs ?? FINALITY_PASS_MS
    this.nodeReadTimeoutMs = deps.nodeReadTimeoutMs ?? NODE_READ_TIMEOUT_MS
    this.now = deps.now ?? Date.now
    this.wait = deps.wait ?? defaultWait
  }

  getState(): NodeChainState {
    return { ...this.state }
  }

  /** The last verified pass; undefined after a failed or refused pass. */
  snapshot(): ChainPass | undefined {
    return this.state.lastPass
  }

  subscribe(listener: NodeChainListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Terminal: no more passes. Resolves once the pass in flight has finished. */
  async dispose(): Promise<void> {
    this.state = { ...this.state, disposed: true }
    await this.inFlight?.catch(() => undefined)
  }

  /** Single-flight: a call during a pass joins it. */
  runPass({ phase }: { phase: ChainCheckPhase }): Promise<ChainPassResult> {
    if (this.state.disposed) {
      return Promise.resolve({
        kind: "unknown",
        source: "node",
        cause: new Error("monitor disposed"),
      })
    }
    if (this.inFlight) return this.inFlight
    this.inFlight = this.doPass(phase).finally(() => {
      this.inFlight = undefined
    })
    return this.inFlight
  }

  /**
   * L1's finalized block and the status pinned to it, at most once per `finalityIntervalMs`; a failed
   * read (a provider without the finalized tag) is not retried before the interval either. Never
   * touches the verdict or the anchor.
   */
  finalityObservation(): Promise<FinalityObservation | undefined> {
    const last = this.state.lastFinality
    if (last && this.now() - last.takenAt < this.finalityIntervalMs) return Promise.resolve(last)
    if (
      this.finalityFailedAt !== undefined &&
      this.now() - this.finalityFailedAt < this.finalityIntervalMs
    )
      return Promise.resolve(undefined)
    if (this.finalityInFlight) return this.finalityInFlight
    this.finalityInFlight = this.readFinality().finally(() => {
      this.finalityInFlight = undefined
    })
    return this.finalityInFlight
  }

  private async readFinality(): Promise<FinalityObservation | undefined> {
    for (let attempt = 0; ; attempt++) {
      try {
        const l1Block = await this.deps.readL1Block("finalized")
        const status = await this.deps.readStatus({ l1Block })
        const observation: FinalityObservation = Object.freeze({
          takenAt: this.now(),
          l1Block,
          provenCheckpoint: status.provenCheckpoint,
          archiveAt: (checkpoint: number) => this.deps.readArchiveAt(checkpoint, { l1Block }),
        })
        this.state = { ...this.state, lastFinality: observation }
        this.finalityFailedAt = undefined
        return observation
      } catch (cause) {
        const refused = cause instanceof RollupReadError && cause.pinRefused
        if (!refused || attempt >= this.retries) {
          this.finalityFailedAt = this.now()
          return undefined
        }
        await this.wait(this.retryDelayMs)
      }
    }
  }

  private fire(phase: ChainCheckPhase, outcome: ChainCheckOutcome) {
    try {
      this.deps.onEvent?.(phase, outcome)
    } catch (err) {
      console.warn("[NodeChainMonitor] onEvent threw:", err)
    }
  }

  private emit() {
    const snapshot = this.getState()
    for (const listener of this.listeners) {
      try {
        listener(snapshot)
      } catch (err) {
        console.warn("[NodeChainMonitor] listener threw:", err)
      }
    }
  }

  private async doPass(phase: ChainCheckPhase): Promise<ChainPassResult> {
    if (this.state.status === "disagrees" && this.state.reason) {
      return { kind: "disagrees", reason: this.state.reason }
    }

    let attempt = await this.observe()
    if (attempt.kind === "ahead" || attempt.kind === "mismatch") {
      this.fire(phase, attempt.kind === "ahead" ? "ahead" : "archive_mismatch")
      await this.wait(this.confirmDelayMs)
      if (this.state.disposed)
        return { kind: "unknown", source: "node", cause: new Error("monitor disposed") }
      const second = await this.observe()
      if (second.kind === "ahead" || second.kind === "mismatch") {
        const reason =
          second.kind === "ahead"
            ? new ChainMismatchError({
                field: second.field,
                expected: second.expected,
                got: second.got,
              })
            : new ChainMismatchError({
                field: "archive",
                expected: second.expected,
                got: second.got,
              })
        this.fire(phase, "refused")
        this.state = {
          ...this.state,
          status: "disagrees",
          reason,
          lastPass: undefined,
          behindBy: undefined,
        }
        this.emit()
        return { kind: "disagrees", reason }
      }
      attempt = second
    }

    if (attempt.kind === "unknown") {
      this.fire(phase, attempt.source === "l1" ? "l1_unavailable" : "node_unreachable")
      this.state = { ...this.state, lastPass: undefined }
      this.emit()
      return attempt
    }

    const { tips, observation, anchor, l1Block } = attempt
    const pass: ChainPass = Object.freeze({
      takenAt: this.now(),
      verdict: attempt.kind,
      behindBy: attempt.behindBy,
      laggingRaw: rawLag(tips, observation, this.lagThreshold),
      nodeProposedBlock: tips.proposed.number,
      tips,
      observation,
      anchor,
      archiveAt: (checkpoint: number) => this.deps.readArchiveAt(checkpoint, { l1Block }),
      bindAtOwnCheckpoint: (block: BlockRef) => this.bindAtOwnCheckpoint(block, l1Block),
      bindUnderAnchor: (block: BlockRef) => this.bindUnderAnchor(block, anchor),
    })
    const wasBehind = this.state.status === "behind"
    this.state = {
      ...this.state,
      status: attempt.kind,
      lastPass: pass,
      behindBy: attempt.kind === "behind" ? attempt.behindBy : undefined,
    }
    if (attempt.kind === "behind" && !wasBehind) this.fire(phase, "behind")
    this.emit()
    return { kind: attempt.kind, pass }
  }

  /** A node read that never answers must not hold the pass, and every caller that joins it, forever. */
  private nodeRead<T>(read: Promise<T>, what: string): Promise<T> {
    return withinTimeout(read, this.nodeReadTimeoutMs, what)
  }

  private async readSlotSeconds(): Promise<number> {
    if (this.slotSeconds !== undefined) return this.slotSeconds
    const slot = (await this.nodeRead(this.deps.node.getL1Constants(), "getL1Constants"))
      .ethereumSlotDuration
    if (!Number.isInteger(slot)) {
      throw new Error(`ethereumSlotDuration ${String(slot)} is not an integer`)
    }
    this.slotSeconds = Math.min(Math.max(slot, 1), SLOT_SECONDS_MAX)
    return this.slotSeconds
  }

  private async observe(): Promise<Attempt> {
    const nodeReads = Promise.all([
      this.nodeRead(this.deps.node.getChainTips(), "getChainTips"),
      this.readSlotSeconds(),
    ])
    const blockRead = this.deps.readL1Block("latest")
    const [nodeResult, blockResult] = await Promise.allSettled([nodeReads, blockRead])
    if (nodeResult.status === "rejected")
      return { kind: "unknown", source: "node", cause: nodeResult.reason }
    const [tips, slotSeconds] = nodeResult.value
    if (blockResult.status === "rejected")
      return { kind: "unknown", source: "l1", cause: blockResult.reason }

    const checkpoint = tips.checkpointed.checkpoint.number
    let l1Block: L1BlockRef | undefined = blockResult.value
    let observation: RollupObservation
    for (let attempt = 0; ; attempt++) {
      try {
        l1Block ??= await this.deps.readL1Block("latest")
        observation = await this.deps.readObservation({ l1Block, checkpoint, slotSeconds })
        break
      } catch (cause) {
        const refused = cause instanceof RollupReadError && cause.pinRefused
        if (!refused || attempt >= this.retries) return { kind: "unknown", source: "l1", cause }
        await this.wait(this.retryDelayMs)
        l1Block = undefined
      }
    }

    const verdict = judgeChainTips({ node: tips, l1: observation, lagThreshold: this.lagThreshold })
    if (verdict.kind === "ahead") return verdict

    const key = anchorKey(tips, observation)
    let anchor = this.anchorCache?.key === key ? this.anchorCache.anchor : undefined
    if (!anchor) {
      let result
      try {
        result = await this.nodeRead(
          verifyChainAnchor({ node: this.deps.node, tips, observation }),
          "the anchor proof",
        )
      } catch (cause) {
        return { kind: "unknown", source: "node", cause }
      }
      if (result.kind === "mismatch")
        return { kind: "mismatch", expected: result.expected, got: result.got }
      anchor = result.anchor
      this.anchorCache = { key, anchor }
    }

    return {
      kind: verdict.kind,
      behindBy: verdict.kind === "behind" ? verdict.checkpoints : 0,
      tips,
      observation,
      anchor,
      l1Block,
    }
  }

  private async bindAtOwnCheckpoint(
    block: BlockRef,
    l1Block: L1BlockRef,
  ): Promise<BlockBinding | undefined> {
    if (!isValidLeafIndex(block.number)) return undefined
    const data = await this.nodeRead(
      this.deps.node.getBlockData(BlockNumber(block.number)),
      "getBlockData",
    )
    if (!data || data.blockHash.toString() !== block.hash.toLowerCase()) return undefined
    const number = data.checkpointNumber
    const checkpoint = await this.nodeRead(
      this.deps.node.getCheckpoint(CheckpointNumber(number)),
      "getCheckpoint",
    )
    if (!checkpoint) return undefined
    const last = checkpoint.startBlock + checkpoint.blockCount - 1
    const archive = await this.deps.readArchiveAt(number, { l1Block })
    if (!archive) return undefined
    const proof = await this.nodeRead(
      proveBlockUnderArchive({
        node: this.deps.node,
        referenceBlock: last + 1,
        block,
        root: archive,
      }),
      "the block proof",
    )
    return proof === "verified" ? { number, archive } : undefined
  }

  private async bindUnderAnchor(
    block: BlockRef,
    anchor: ChainAnchor,
  ): Promise<BlockBinding | undefined> {
    const proof = await this.nodeRead(
      proveBlockUnderArchive({
        node: this.deps.node,
        referenceBlock: anchor.lastLeaf + 1,
        block,
        root: anchor.root,
      }),
      "the block proof",
    )
    return proof === "verified" ? { number: anchor.checkpoint, archive: anchor.root } : undefined
  }
}
