import { CheckpointNumber, EpochNumber } from "@aztec-labs/foundation/branded-types"
import { RollupAbi } from "@aztec-foundation/l1-artifacts/RollupAbi"
import {
  getEpochAtSlot,
  getSlotAtTimestamp,
  getSlotRangeForEpoch,
  getStartTimestampForEpoch,
  type L1RollupConstants,
} from "@aztec-labs/stdlib/epoch-helpers"
import { MAX_RPC_CHECKPOINTS_DATA_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import type { Address, PublicClient } from "viem"
import { bestEffort } from "@obsidion/core/errors"

export type SpeedupRollupConstants = Pick<
  L1RollupConstants,
  "l1GenesisTime" | "slotDuration" | "epochDuration"
>

export interface ProofLatency {
  fullProofSeconds: number
  partialProofSeconds: number
}

export type SpeedupConfidence = "measured" | "fallback"

export interface ProofCalibration extends ProofLatency {
  confidence: SpeedupConfidence
}

export const LAST_TIPPED_CHECKPOINT_INDEX = 25

export const DEFAULT_PROOF_LATENCY: ProofLatency = {
  fullProofSeconds: 300,
  partialProofSeconds: 180,
}

export interface BurnLanding {
  expected: number
  earliest: number
  latest: number
}

const LANDED: BurnLanding = { expected: 0, earliest: 0, latest: 0 }

export interface WithdrawalSpeedupInput {
  constants: SpeedupRollupConstants
  now: number
  landing: BurnLanding
  predecessorProvenAt?: number
  calibration: ProofCalibration
}

export interface WithdrawalSpeedupEstimate {
  epoch: EpochNumber
  checkpointIndex: number
  standardEtaSeconds: number
  tippedEtaSeconds: number
  speedupSeconds: number
  worstSpeedupSeconds: number
  confidence: SpeedupConfidence
  pastTipCutoff: boolean
}

function epochEnd(epoch: number, constants: SpeedupRollupConstants): number {
  return Number(getStartTimestampForEpoch(EpochNumber(epoch + 1), constants))
}

export function burnPosition(
  constants: SpeedupRollupConstants,
  landsAt: number,
): { epoch: EpochNumber; checkpointIndex: number } {
  const slot = getSlotAtTimestamp(BigInt(Math.floor(landsAt)), constants)
  const epoch = getEpochAtSlot(slot, constants)
  const [firstSlot] = getSlotRangeForEpoch(epoch, constants)
  return { epoch, checkpointIndex: slot - firstSlot + 1 }
}

function estimateAt(input: WithdrawalSpeedupInput, landsAt: number) {
  const { constants, now, calibration } = input
  const { epoch, checkpointIndex } = burnPosition(constants, landsAt)
  const expectedEpoch = burnPosition(constants, now + Math.max(0, input.landing.expected)).epoch
  const predecessorProvenAt =
    (epoch === expectedEpoch ? input.predecessorProvenAt : undefined) ??
    Math.max(now, epochEnd(epoch - 1, constants) + calibration.fullProofSeconds)
  const standard = Math.max(
    epochEnd(epoch, constants) + calibration.fullProofSeconds,
    predecessorProvenAt,
  )
  const partial = landsAt + calibration.partialProofSeconds
  const tipped = Math.min(standard, Math.max(partial, predecessorProvenAt))
  return { epoch, checkpointIndex, standard, tipped }
}

export function estimateWithdrawalSpeedup(
  input: WithdrawalSpeedupInput,
): WithdrawalSpeedupEstimate {
  const { constants, now, landing } = input
  const earliest = now + Math.max(0, Math.min(landing.earliest, landing.expected))
  const latest = now + Math.max(landing.latest, landing.expected, 0)
  const landsAt = now + Math.max(0, landing.expected)
  const { epoch, checkpointIndex, standard, tipped } = estimateAt(input, landsAt)
  const ends = [latest]
  for (let e = burnPosition(constants, earliest).epoch; epochEnd(e, constants) <= latest; e++) {
    ends.push(epochEnd(e, constants) - 1)
  }
  const worstSpeedupSeconds = Math.min(
    ...ends.map((at) => {
      const point = estimateAt(input, at)
      return point.standard - point.tipped
    }),
  )
  return {
    epoch,
    checkpointIndex,
    standardEtaSeconds: standard - landsAt,
    tippedEtaSeconds: tipped - landsAt,
    speedupSeconds: standard - tipped,
    worstSpeedupSeconds,
    confidence: input.calibration.confidence,
    pastTipCutoff: ends.some(
      (at) => burnPosition(constants, at).checkpointIndex > LAST_TIPPED_CHECKPOINT_INDEX,
    ),
  }
}

export type WithdrawalSpeedupNode = Pick<
  AztecNode,
  "getL1Constants" | "getL1ContractAddresses" | "getCheckpointNumber" | "getCheckpointsData"
>

export interface WithdrawalSpeedupEstimatorOptions {
  fallback?: ProofLatency
  calibrationEpochs?: number
  minSamples?: number
  cacheTtlSeconds?: number
  now: () => number
}

const MAX_CALIBRATION_BLOCKS = 10_000n

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export class WithdrawalSpeedupEstimator {
  private readonly fallback: ProofLatency
  private readonly calibrationEpochs: number
  private readonly minSamples: number
  private readonly cacheTtlSeconds: number
  private readonly now: () => number
  private constants?: Promise<L1RollupConstants>
  private cached?: { at: number; value: ProofCalibration }
  private inflight?: Promise<ProofCalibration>
  private readonly provenSeen = new Map<number, number>()

  constructor(
    private readonly deps: { node: WithdrawalSpeedupNode; publicClient: PublicClient },
    options: WithdrawalSpeedupEstimatorOptions,
  ) {
    this.fallback = options.fallback ?? DEFAULT_PROOF_LATENCY
    this.calibrationEpochs = options.calibrationEpochs ?? 6
    this.minSamples = options.minSamples ?? 3
    this.cacheTtlSeconds = options.cacheTtlSeconds ?? 300
    this.now = options.now
  }

  estimate(landing: BurnLanding): Promise<WithdrawalSpeedupEstimate> {
    return this.estimateWithReads((now) => ({ now, landing }))
  }

  estimateLanded(landedAtSeconds: number): Promise<WithdrawalSpeedupEstimate> {
    return this.estimateWithReads(() => ({ now: landedAtSeconds, landing: LANDED }))
  }

  private async estimateWithReads(
    burn: (now: number) => Pick<WithdrawalSpeedupInput, "now" | "landing">,
  ): Promise<WithdrawalSpeedupEstimate> {
    const [constants, head] = await Promise.all([
      this.l1Constants(),
      this.deps.publicClient.getBlock({ blockTag: "latest" }),
    ])
    const now = Number(head.timestamp)
    const { now: landsFrom, landing } = burn(now)
    const { epoch } = burnPosition(constants, landsFrom + Math.max(0, landing.expected))
    const [predecessorProven, calibration] = await Promise.all([
      this.isProvenBefore(epoch, constants, now),
      this.calibrate(),
    ])
    const seen = predecessorProven ? this.provenSeen.get(epoch) ?? now : undefined
    if (seen !== undefined) this.provenSeen.set(epoch, seen)
    return estimateWithdrawalSpeedup({
      constants,
      now: landsFrom,
      landing,
      predecessorProvenAt: seen === undefined ? undefined : Math.max(landsFrom, seen),
      calibration,
    })
  }

  calibrate(): Promise<ProofCalibration> {
    if (this.cached && this.now() - this.cached.at < this.cacheTtlSeconds)
      return Promise.resolve(this.cached.value)
    this.inflight ??= bestEffort("withdraw.calibrationUnread", this.measure())
      .then((value) => {
        if (!value) return { ...this.fallback, confidence: "fallback" as const }
        this.cached = { at: this.now(), value }
        return value
      })
      .finally(() => {
        this.inflight = undefined
      })
    return this.inflight
  }

  private l1Constants(): Promise<L1RollupConstants> {
    this.constants ??= this.deps.node.getL1Constants().catch((err) => {
      this.constants = undefined
      throw err
    })
    return this.constants
  }

  private async isProvenBefore(
    epoch: number,
    constants: L1RollupConstants,
    now: number,
  ): Promise<boolean> {
    const proven = await this.deps.node.getCheckpointNumber("proven")
    const [next] = await this.deps.node.getCheckpointsData({
      from: CheckpointNumber(proven + 1),
      limit: 1,
    })
    if (next) return getEpochAtSlot(next.header.slotNumber, constants) >= epoch
    return now >= epochEnd(epoch - 1, constants)
  }

  private async measure(): Promise<ProofCalibration> {
    const { node, publicClient } = this.deps
    const constants = await this.l1Constants()
    const { rollupAddress } = await node.getL1ContractAddresses()
    const head = await publicClient.getBlockNumber()
    const epochBlocks = BigInt(
      Math.ceil(
        (constants.epochDuration * constants.slotDuration) / constants.ethereumSlotDuration,
      ),
    )
    const span = epochBlocks * BigInt(this.calibrationEpochs)
    const window = span < MAX_CALIBRATION_BLOCKS ? span : MAX_CALIBRATION_BLOCKS
    const fromBlock =
      head - window > constants.l1StartBlock ? head - window : constants.l1StartBlock
    const logs = await publicClient.getContractEvents({
      address: rollupAddress.toString() as Address,
      abi: RollupAbi,
      eventName: "L2ProofVerified",
      fromBlock,
      toBlock: head,
    })
    const proofs: { checkpoint: number; block: bigint }[] = []
    for (const log of logs) {
      if (log.args.checkpointNumber === undefined || log.blockNumber === null) continue
      const checkpoint = Number(log.args.checkpointNumber)
      if (checkpoint > (proofs.at(-1)?.checkpoint ?? -1))
        proofs.push({ checkpoint, block: log.blockNumber })
    }
    if (proofs.length === 0) return this.fromSamples([], [])

    const provenAt = new Map<bigint, number>()
    await Promise.all(
      [...new Set(proofs.map((p) => p.block))].map(async (blockNumber) => {
        provenAt.set(blockNumber, Number((await publicClient.getBlock({ blockNumber })).timestamp))
      }),
    )
    const first = Math.min(...proofs.map((p) => p.checkpoint))
    const last = Math.max(...proofs.map((p) => p.checkpoint))
    const from = Math.max(first, last + 2 - MAX_RPC_CHECKPOINTS_DATA_LEN)
    const checkpoints = await node.getCheckpointsData({
      from: CheckpointNumber(from),
      limit: last - from + 2,
    })
    const byNumber = new Map(checkpoints.map((c) => [Number(c.checkpointNumber), c]))

    const full: number[] = []
    const partial: number[] = []
    let predecessor: { epoch: number; provenAt: number } | undefined
    for (const proof of proofs) {
      const checkpoint = byNumber.get(proof.checkpoint)
      const at = provenAt.get(proof.block)
      if (!checkpoint || at === undefined) {
        predecessor = undefined
        continue
      }
      const epoch = getEpochAtSlot(checkpoint.header.slotNumber, constants)
      const end = epochEnd(epoch, constants)
      const next = byNumber.get(proof.checkpoint + 1)
      const isFull = next ? getEpochAtSlot(next.header.slotNumber, constants) > epoch : at >= end
      if (isFull) {
        if (at > end) full.push(at - end)
      } else if (predecessor) {
        const gate = predecessor.epoch < epoch ? predecessor.provenAt : 0
        const latency = at - Math.max(Number(checkpoint.l1.timestamp), gate)
        if (latency > 0) partial.push(latency)
      }
      predecessor = { epoch, provenAt: at }
    }
    return this.fromSamples(full, partial)
  }

  private fromSamples(full: number[], partial: number[]): ProofCalibration {
    const measuredFull = full.length >= this.minSamples ? median(full) : undefined
    const measuredPartial = partial.length >= this.minSamples ? median(partial) : undefined
    return {
      fullProofSeconds: measuredFull ?? this.fallback.fullProofSeconds,
      partialProofSeconds: measuredPartial ?? this.fallback.partialProofSeconds,
      confidence:
        measuredFull !== undefined && measuredPartial !== undefined ? "measured" : "fallback",
    }
  }
}
