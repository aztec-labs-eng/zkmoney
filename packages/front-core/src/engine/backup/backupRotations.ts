import { Fr } from "@aztec-labs/aztec.js/fields"
import type { PrfSlot, SipaGeneration } from "@obsidion/core/types"
import { isIntentDeployArgs, RECOVERY_LOG_FIELDS, type PersistedRotation } from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { PASSKEY_ENVELOPE_BYTES } from "../../oxide/passkeyEnvelope.js"
import { migrateBackupRotations } from "../../storageMigrations/backupRotations"
import type { Database } from "../store/database"
import { bestEffort, bestEffortSync, WalletError, type Failure } from "../errors"
import { loadRecords, type RecordSet } from "../store/persistentStore"
import type { SipaOrigin } from "../deposits/sipaDeposits"
import type { ReadonlyStore } from "../store/store"
import { strictRecords, type StrictRecords } from "../store/strictRecords"
import type { OperationIndex } from "../operations/operations"
import { moveSendState } from "./moveSends"
import {
  fundingLanding,
  fundingSent,
  fundingState,
  moveSendLanded,
  rotationTransition,
  withReadBalances,
  type FundingState,
  type RotationEvent,
} from "./rotationTransition"

export const BACKUP_ROTATION_PHASES = [
  "created",
  "signed",
  "published",
  "funded",
  "swept",
  "rerooted",
  "moved",
  "done",
  "installed",
  "conflict",
  "recovered",
  "attention",
] as const
export type BackupRotationPhase = (typeof BACKUP_ROTATION_PHASES)[number]

export const BACKUP_ROTATION_ATTENTIONS = ["stranded", "route", "corrupt", "move"] as const
export type BackupRotationAttention = (typeof BACKUP_ROTATION_ATTENTIONS)[number]

export interface BackupRotationPasskey {
  credentialId: string
  pubkeyHex: string
  envelopeHex?: string
  pointer?: Hex
  nonDiscoverable?: true
  userHandle: string
  prfSlot: PrfSlot
  prfAaguid?: string
  securityKey: boolean
  backupEligible?: boolean
  transports?: readonly string[]
}

export interface BackupRotationPlan {
  address: string
  fundingAmount: string
  deposited?: string
  credited: string
  proverTip?: string
  approvals: number
  refunds?: number
  moves: number
  takesMs?: number
}

export interface StoredAddPasskeyIntent {
  rollupVersion: string
  recipientCommitment: Hex
  owner: Address
  nonce: string
  accountGasLimits: Hex
  record: StoredUserRecord
  namePortalRecipient: Hex
  key: StoredKey
  metadata: Hex
}

export interface StoredUserRecord {
  l2Address: Hex
  rollupVersion: string
  publicKey: { x: string; y: string }
  resolverOperator: Address
}

export interface StoredKey {
  qx: Hex
  qy: Hex
}

export interface StoredAuthKey {
  key: StoredKey
  metadata: Hex
}

export type StoredDeployArgs = {
  implementation: Address
  intentHash: Hex
  recoveryCommitment: Hex
  resweepable: boolean
} & ({ rollupVersion?: undefined } | { rollupVersion: string; forwardingTable: Address })

export interface BackupRotationStored {
  owner: Address
  intent: StoredAddPasskeyIntent
  sharedSecretSalt?: Hex
  nonce: string
  builtOver: StoredUserRecord
  expectedKeys: StoredAuthKey[]
  implementation: Address
  deployArgs: StoredDeployArgs
  sipa: Address
  add: { pubkey: StoredKey; credentialId: Hex; envelope?: Hex }
  signature?: Hex
}

export function storeRotation(rotation: PersistedRotation): BackupRotationStored {
  const { intent, builtOver, deployArgs } = rotation
  return {
    owner: rotation.owner,
    intent: {
      rollupVersion: intent.rollupVersion.toString(),
      recipientCommitment: intent.recipientCommitment,
      owner: intent.owner,
      nonce: intent.nonce.toString(),
      accountGasLimits: intent.accountGasLimits,
      record: {
        l2Address: intent.record.l2Address,
        rollupVersion: intent.record.rollupVersion.toString(),
        publicKey: {
          x: intent.record.publicKey.x.toString(),
          y: intent.record.publicKey.y.toString(),
        },
        resolverOperator: intent.record.resolverOperator,
      },
      namePortalRecipient: intent.namePortalRecipient,
      key: { qx: intent.key.qx, qy: intent.key.qy },
      metadata: intent.metadata,
    },
    sharedSecretSalt: rotation.sharedSecretSalt.toString() as Hex,
    nonce: rotation.nonce.toString(),
    builtOver: {
      l2Address: builtOver.l2Address,
      rollupVersion: builtOver.rollupVersion.toString(),
      publicKey: { x: builtOver.publicKey.x.toString(), y: builtOver.publicKey.y.toString() },
      resolverOperator: builtOver.resolverOperator,
    },
    expectedKeys: rotation.expectedKeys.map(({ key, metadata }) => ({
      key: { qx: key.qx, qy: key.qy },
      metadata,
    })),
    implementation: rotation.implementation,
    deployArgs: isIntentDeployArgs(deployArgs)
      ? { ...deployArgs, rollupVersion: deployArgs.rollupVersion.toString() }
      : deployArgs,
    sipa: rotation.sipa,
    add: {
      pubkey: { qx: rotation.add.pubkey.qx, qy: rotation.add.pubkey.qy },
      credentialId: rotation.add.credentialId,
      envelope: rotation.add.envelope,
    },
    signature: rotation.signature,
  }
}

export function rotationDepositOrigin(
  rotation: Pick<BackupRotationStored, "owner" | "deployArgs">,
  deployment: { generations: readonly SipaGeneration[]; accountFactory: Address },
): SipaOrigin {
  const { deployArgs } = rotation
  const recovery = {
    implementation: deployArgs.implementation,
    intentHash: deployArgs.intentHash,
    recoveryCommitment: deployArgs.recoveryCommitment,
    resweepable: deployArgs.resweepable,
    recoveryAccount: rotation.owner,
    accountFactory: deployment.accountFactory,
  }
  if (deployArgs.rollupVersion !== undefined) {
    const generation = deployment.generations.find(
      (generation) =>
        generation.sipaFactory &&
        sameAddress(generation.forwardingTable, deployArgs.forwardingTable),
    )
    if (!generation?.sipaFactory) {
      throw new WalletError("config.invalid", "no intent factory serves the rotation's table")
    }
    return {
      ...recovery,
      protocol: "account",
      sipaFactory: generation.sipaFactory as Address,
      rollupVersion: deployArgs.rollupVersion,
      forwardingTable: deployArgs.forwardingTable,
    }
  }
  const generation = deployment.generations.find((generation) =>
    sameAddress(generation.addPasskeySIPAImplementation, deployArgs.implementation),
  )
  if (!generation?.addPasskeySIPAFactory || !generation.forwardingTable) {
    throw new WalletError("config.invalid", "no add-passkey factory clones the rotation's SIPA")
  }
  return {
    ...recovery,
    protocol: "factory",
    sipaFactory: generation.addPasskeySIPAFactory as Address,
    forwardingTable: generation.forwardingTable as Address,
  }
}

const stripped = (field: "salt" | "signature" | "envelope") =>
  new WalletError("backupPasskey.recordStripped", `the ${field} has left the record`)

export function persistedRotation(stored: BackupRotationStored): PersistedRotation {
  if (!stored.sharedSecretSalt) throw stripped("salt")
  if (!stored.signature) throw stripped("signature")
  if (!stored.add.envelope) throw stripped("envelope")
  const { intent, builtOver, deployArgs } = stored
  return {
    owner: stored.owner,
    intent: {
      rollupVersion: BigInt(intent.rollupVersion),
      recipientCommitment: intent.recipientCommitment,
      owner: intent.owner,
      nonce: BigInt(intent.nonce),
      accountGasLimits: intent.accountGasLimits,
      record: {
        l2Address: intent.record.l2Address,
        rollupVersion: BigInt(intent.record.rollupVersion),
        publicKey: { x: BigInt(intent.record.publicKey.x), y: BigInt(intent.record.publicKey.y) },
        resolverOperator: intent.record.resolverOperator,
      },
      namePortalRecipient: intent.namePortalRecipient,
      key: { ...intent.key },
      metadata: intent.metadata,
    },
    sharedSecretSalt: Fr.fromHexString(stored.sharedSecretSalt),
    nonce: BigInt(stored.nonce),
    builtOver: {
      l2Address: builtOver.l2Address,
      rollupVersion: BigInt(builtOver.rollupVersion),
      publicKey: { x: BigInt(builtOver.publicKey.x), y: BigInt(builtOver.publicKey.y) },
      resolverOperator: builtOver.resolverOperator,
    },
    expectedKeys: stored.expectedKeys.map(({ key, metadata }) => ({ key: { ...key }, metadata })),
    implementation: stored.implementation,
    deployArgs:
      deployArgs.rollupVersion === undefined
        ? deployArgs
        : { ...deployArgs, rollupVersion: BigInt(deployArgs.rollupVersion) },
    sipa: stored.sipa,
    add: {
      pubkey: { ...stored.add.pubkey },
      credentialId: stored.add.credentialId,
      envelope: stored.add.envelope,
    },
    signature: stored.signature,
  }
}

export type BackupFundingOutcome = "mined" | "swept" | "reverted" | "dead"

export interface BackupFunding {
  attemptId: string
  localId: string
  operationId: string
  session?: string
  expiresAtMs?: number
  outcome?: BackupFundingOutcome
}

export const fundingLocalId = (attemptId: string): string => `wdraw_backup_${attemptId}`

export interface BackupPublish {
  l2Block?: number
  count: number
  lastAt?: number
  history: { l2Block: number; at: number }[]
}

export interface MoveSend {
  operationId?: string
  expiresAtMs?: number
  inclusion?: { blockNumber: number; blockHash: string }
  effect?: "reverted"
  checkpointed?: true
}

export interface TokenAmount {
  token: string
  amount: string
}

export interface MoveChunkRecord extends MoveSend, TokenAmount {
  preauth?: number
}

export interface LinkRefundRecord extends MoveSend {
  link: string
  preauth?: number
  skipped?: true
}

export interface LinkRefunds {
  declined?: true
  links: LinkRefundRecord[]
}

export interface MoveRun {
  plannedAt: number
  m: number
  depositBound: boolean
  declined?: true
  chunks: MoveChunkRecord[]
}

export interface PreauthorizedSend {
  token?: string
  amount?: string
  link?: string
  nonce: Hex
  batch: number
  failure?: Failure
}

export interface PreauthorizedBatch {
  intents: Hex[]
  witness: Hex
}

export interface MovePreauth {
  funding: string
  batches: PreauthorizedBatch[]
  sends: PreauthorizedSend[]
  complete?: true
}

export interface BackupRotationRecord {
  owner: string
  attemptId: string
  phase: BackupRotationPhase
  attention?: BackupRotationAttention
  heldAt?: number
  suspended?: BackupRotationPhase
  backup: BackupRotationPasskey
  plan?: BackupRotationPlan
  rotation?: BackupRotationStored
  fromBlock?: number
  publish?: BackupPublish
  fundings: BackupFunding[]
  installed?: { blockHash: Hex }
  sweep?: {
    index: string
    blockNumber?: number
    blockHash: Hex
    credited: string
    recheck?: "gone" | "deep" | "lost"
  }
  unswept?: true
  dismissed?: true
  recovery?: { txHash: Hex }
  recovered?: { txHash: Hex }
  reroot?: {
    batch?: Hex
    switched?: boolean
    rebound?: boolean
    receiveCode?: boolean
    oneKeyBalances?: TokenAmount[]
  }
  move?: { runs: MoveRun[] }
  refunds?: LinkRefunds
  preauth?: MovePreauth
  createdAt: number
  updatedAt: number
}

const PRF_SLOTS: readonly PrfSlot[] = ["first", "second"]
const SWEEP_RECHECKS: readonly NonNullable<
  NonNullable<BackupRotationRecord["sweep"]>["recheck"]
>[] = ["gone", "deep", "lost"]
const APPROVED: readonly BackupRotationPhase[] = [
  "signed",
  "published",
  "funded",
  "swept",
  "rerooted",
  "moved",
  "installed",
]
const PLANNED: readonly BackupRotationPhase[] = [...APPROVED, "done"]
const STRIPPED: readonly BackupRotationPhase[] = ["done", "recovered", "attention"]
export const BACKUP_FUNDING_OUTCOMES: readonly BackupFundingOutcome[] = [
  "mined",
  "swept",
  "reverted",
  "dead",
]

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isBool = (v: unknown): v is boolean => typeof v === "boolean"
const isDecimal = (v: unknown): v is string => typeof v === "string" && /^\d+$/.test(v)
const isHex = (v: unknown): v is Hex => typeof v === "string" && /^0x([0-9a-fA-F]{2})*$/.test(v)
const isHexOf = (v: unknown, bytes: number): v is Hex => isHex(v) && v.length === 2 + 2 * bytes
const isAddress = (v: unknown): v is Address => isHexOf(v, 20)
const isWord = (v: unknown): v is Hex => isHexOf(v, 32)
const isField = (v: unknown): v is Hex => isWord(v) && BigInt(v) < Fr.MODULUS
const isHexBytes = (v: unknown, bytes: number): v is string =>
  typeof v === "string" && v.length === 2 * bytes && /^[0-9a-f]+$/i.test(v)
const oneOf = <T extends string>(set: readonly T[], v: unknown): v is T => set.includes(v as T)
const optional = (v: unknown, check: (v: unknown) => boolean) => v === undefined || check(v)
const arrayOf = <T>(v: unknown, check: (v: unknown) => v is T): v is T[] =>
  Array.isArray(v) && v.every(check)
const sameAddress = (left: string | undefined, right: string) =>
  left?.toLowerCase() === right.toLowerCase()

function isPlan(v: unknown): v is BackupRotationPlan {
  return (
    isObj(v) &&
    isStr(v.address) &&
    isDecimal(v.fundingAmount) &&
    optional(v.deposited, isDecimal) &&
    isDecimal(v.credited) &&
    optional(v.proverTip, isDecimal) &&
    isNum(v.approvals) &&
    optional(v.refunds, isNum) &&
    isNum(v.moves) &&
    optional(v.takesMs, isNum)
  )
}

const isKey = (v: unknown): v is StoredKey => isObj(v) && isWord(v.qx) && isWord(v.qy)
const isAuthKey = (v: unknown): v is StoredAuthKey => isObj(v) && isKey(v.key) && isHex(v.metadata)

function isIntent(v: unknown): v is StoredAddPasskeyIntent {
  return (
    isObj(v) &&
    isDecimal(v.rollupVersion) &&
    isWord(v.recipientCommitment) &&
    isAddress(v.owner) &&
    isDecimal(v.nonce) &&
    isWord(v.accountGasLimits) &&
    isUserRecord(v.record) &&
    isWord(v.namePortalRecipient) &&
    isKey(v.key) &&
    isHex(v.metadata)
  )
}

function isUserRecord(v: unknown): v is StoredUserRecord {
  return (
    isObj(v) &&
    isWord(v.l2Address) &&
    isDecimal(v.rollupVersion) &&
    isObj(v.publicKey) &&
    isDecimal(v.publicKey.x) &&
    isDecimal(v.publicKey.y) &&
    isAddress(v.resolverOperator)
  )
}

function isDeployArgs(v: unknown): v is StoredDeployArgs {
  return (
    isObj(v) &&
    isAddress(v.implementation) &&
    isWord(v.intentHash) &&
    isWord(v.recoveryCommitment) &&
    isBool(v.resweepable) &&
    (v.rollupVersion === undefined || (isDecimal(v.rollupVersion) && isAddress(v.forwardingTable)))
  )
}

function isStoredRotation(v: unknown, whole: boolean): v is BackupRotationStored {
  if (!isObj(v) || !isAddress(v.owner) || !isIntent(v.intent)) return false
  if (!isDecimal(v.nonce) || !isUserRecord(v.builtOver)) return false
  if (!arrayOf(v.expectedKeys, isAuthKey) || !isAddress(v.implementation)) return false
  if (!isDeployArgs(v.deployArgs) || !isAddress(v.sipa)) return false
  const add = v.add
  if (!isObj(add) || !isKey(add.pubkey) || !isHex(add.credentialId)) return false
  if (whole ? !isHex(add.envelope) : !optional(add.envelope, isHex)) return false
  if (whole ? !isField(v.sharedSecretSalt) : !optional(v.sharedSecretSalt, isField)) return false
  return whole ? isHex(v.signature) : optional(v.signature, isHex)
}

function isFunding(v: unknown): v is BackupFunding {
  return (
    isObj(v) &&
    isStr(v.attemptId) &&
    isStr(v.localId) &&
    isStr(v.operationId) &&
    optional(v.session, isStr) &&
    optional(v.expiresAtMs, isNum) &&
    optional(v.outcome, (o) => oneOf(BACKUP_FUNDING_OUTCOMES, o)) &&
    !("txHash" in v) &&
    !("sentAt" in v)
  )
}

function isPublish(v: unknown): v is BackupPublish {
  return (
    isObj(v) &&
    optional(v.l2Block, isNum) &&
    isNum(v.count) &&
    optional(v.lastAt, isNum) &&
    arrayOf(
      v.history,
      (h): h is BackupPublish["history"][number] => isObj(h) && isNum(h.l2Block) && isNum(h.at),
    )
  )
}

function isSend(v: Record<string, unknown>): boolean {
  return (
    !("state" in v) &&
    !("txHash" in v) &&
    !("claim" in v) &&
    optional(v.operationId, isStr) &&
    optional(v.expiresAtMs, isNum) &&
    optional(v.inclusion, (i) => isObj(i) && isNum(i.blockNumber) && isStr(i.blockHash)) &&
    optional(v.effect, (e) => e === "reverted") &&
    optional(v.checkpointed, (c) => c === true)
  )
}

const isTokenAmount = (v: unknown): v is TokenAmount =>
  isObj(v) && isStr(v.token) && isDecimal(v.amount)

const isChunk = (v: unknown): v is MoveChunkRecord =>
  isObj(v) && isSend(v) && isTokenAmount(v) && optional(v.preauth, isNum)

const isRefunds = (v: unknown): v is LinkRefunds =>
  isObj(v) &&
  optional(v.declined, (d) => d === true) &&
  arrayOf(
    v.links,
    (l): l is LinkRefundRecord =>
      isObj(l) &&
      isStr(l.link) &&
      isSend(l) &&
      optional(l.preauth, isNum) &&
      optional(l.skipped, (s) => s === true),
  )

const isPreauthSend = (v: unknown): v is PreauthorizedSend =>
  isObj(v) &&
  isField(v.nonce) &&
  isNum(v.batch) &&
  optional(v.failure, (f) => isObj(f) && isStr(f.code) && optional(f.detail, isStr)) &&
  (isStr(v.link)
    ? v.token === undefined && v.amount === undefined
    : isStr(v.token) && isDecimal(v.amount) && v.link === undefined)

const isPreauth = (v: unknown): v is MovePreauth =>
  isObj(v) &&
  isStr(v.funding) &&
  arrayOf(
    v.batches,
    (b): b is PreauthorizedBatch =>
      isObj(b) && arrayOf(b.intents, isField) && b.intents.length > 0 && isHex(b.witness),
  ) &&
  arrayOf(v.sends, isPreauthSend) &&
  v.sends.every((s) => s.batch >= 0 && s.batch < (v.batches as unknown[]).length) &&
  optional(v.complete, (c) => c === true)

const isRun = (v: unknown): v is MoveRun =>
  isObj(v) &&
  isNum(v.plannedAt) &&
  isNum(v.m) &&
  isBool(v.depositBound) &&
  optional(v.declined, (d) => d === true) &&
  arrayOf(v.chunks, isChunk)

function isRecord(v: unknown, key: string): v is BackupRotationRecord {
  if (!isObj(v) || !isStr(v.owner) || v.owner.toLowerCase() !== key) return false
  if (!isStr(v.attemptId) || !oneOf(BACKUP_ROTATION_PHASES, v.phase)) return false
  if (v.phase === "attention" || v.attention !== undefined || v.suspended !== undefined) {
    if (v.phase !== "attention" || !oneOf(BACKUP_ROTATION_ATTENTIONS, v.attention)) return false
    if (!oneOf(BACKUP_ROTATION_PHASES, v.suspended) || v.suspended === "attention") return false
  }
  const b = v.backup
  if (!isObj(b) || !isStr(b.credentialId) || !isStr(b.pubkeyHex) || !isStr(b.userHandle))
    return false
  if (!oneOf(PRF_SLOTS, b.prfSlot) || !isBool(b.securityKey)) return false
  if (!optional(b.backupEligible, isBool)) return false
  if (
    b.envelopeHex === undefined
      ? !STRIPPED.includes(v.phase)
      : !isHexBytes(b.envelopeHex, PASSKEY_ENVELOPE_BYTES)
  )
    return false
  if (!optional(b.pointer, (p) => isHexOf(p, 32 * (1 + RECOVERY_LOG_FIELDS)))) return false
  if (v.plan === undefined ? PLANNED.includes(v.phase) : !isPlan(v.plan)) return false
  if (
    v.rotation === undefined
      ? PLANNED.includes(v.phase)
      : !isStoredRotation(v.rotation, APPROVED.includes(v.phase))
  )
    return false
  if (!optional(v.fromBlock, isNum) || !optional(v.publish, isPublish)) return false
  if (!arrayOf(v.fundings, isFunding)) return false
  if (!optional(v.installed, (i) => isObj(i) && isWord(i.blockHash))) return false
  if (
    !optional(
      v.sweep,
      (s) =>
        isObj(s) &&
        isDecimal(s.index) &&
        optional(s.blockNumber, isNum) &&
        isWord(s.blockHash) &&
        isDecimal(s.credited) &&
        optional(s.recheck, (r) => oneOf(SWEEP_RECHECKS, r)),
    )
  )
    return false
  if (!optional(v.heldAt, isNum)) return false
  if (!optional(v.unswept, (u) => u === true)) return false
  if (!optional(v.dismissed, (d) => d === true)) return false
  if (!optional(v.recovery, (r) => isObj(r) && isWord(r.txHash))) return false
  if (!optional(v.recovered, (r) => isObj(r) && isWord(r.txHash))) return false
  if (
    !optional(
      v.reroot,
      (r) =>
        isObj(r) &&
        optional(r.batch, isWord) &&
        optional(r.switched, isBool) &&
        optional(r.rebound, isBool) &&
        optional(r.receiveCode, isBool) &&
        optional(r.oneKeyBalances, (b) => arrayOf(b, isTokenAmount)),
    )
  )
    return false
  if (!optional(v.move, (m) => isObj(m) && arrayOf(m.runs, isRun))) return false
  if (!optional(v.refunds, isRefunds)) return false
  if (!optional(v.preauth, isPreauth)) return false
  return isNum(v.createdAt) && isNum(v.updatedAt)
}

export const rotationLanding = (
  record: Pick<BackupRotationRecord, "fundings">,
  ops: OperationIndex,
): boolean => record.fundings.some((f) => fundingSent(f, ops) && fundingLanding(f, ops))

export const rotationPaying = (
  record: Pick<BackupRotationRecord, "fundings">,
  ops: OperationIndex,
): boolean => record.fundings.some((f) => !fundingSent(f, ops) && fundingLanding(f, ops))

export function rotationStep(
  record: Pick<BackupRotationRecord, "fundings" | "suspended">,
  phase: BackupRotationPhase,
  ops: OperationIndex,
): 2 | 3 | 4 {
  switch (phase) {
    case "created":
    case "signed":
      return 2
    case "published":
      return rotationLanding(record, ops) ? 3 : 2
    case "funded":
    case "swept":
    case "installed":
      return 3
    case "attention":
      return record.suspended && record.suspended !== "attention"
        ? rotationStep(record, record.suspended, ops)
        : 2
    default:
      return 4
  }
}

export function rotationAsks(
  { refunds, move }: Pick<BackupRotationRecord, "refunds" | "move">,
  ops: OperationIndex,
): number {
  const asking = (send: LinkRefundRecord | MoveChunkRecord) => {
    const state = moveSendState(send, ops)
    return send.preauth === undefined && (state === "planned" || state === "claimed")
  }
  return [...(refunds?.links ?? []), ...(move?.runs.at(-1)?.chunks ?? [])].filter(asking).length
}

export function rerootAhead(
  record: Pick<BackupRotationRecord, "phase" | "suspended" | "reroot">,
): boolean {
  switch (record.phase === "attention" ? record.suspended : record.phase) {
    case "created":
    case "signed":
    case "published":
    case "funded":
      return true
    case "swept":
    case "installed":
      return record.reroot?.switched !== true
    default:
      return false
  }
}

export function moveProgress(
  record: Pick<BackupRotationRecord, "move">,
): { included: number; total: number; depositBound: boolean } | undefined {
  const run = record.move?.runs.at(-1)
  if (!run) return undefined
  const included = run.chunks.filter(moveSendLanded).length
  return { included, total: run.m, depositBound: run.depositBound }
}

export function refundProgress(
  record: Pick<BackupRotationRecord, "refunds">,
): { landed: number; total: number } | undefined {
  const links = record.refunds?.links ?? []
  const landed = links.filter((l) => l.skipped || moveSendLanded(l)).length
  return landed < links.length ? { landed, total: links.length } : undefined
}

export function movesBalance(record: Pick<BackupRotationRecord, "phase" | "reroot">): boolean {
  switch (record.phase) {
    case "swept":
    case "installed":
      return record.reroot?.switched === true
    case "rerooted":
    case "moved":
      return true
    default:
      return false
  }
}

export function rerootPending(
  records: readonly BackupRotationRecord[],
  address: string | undefined,
): boolean {
  if (!address) return false
  const key = address.toLowerCase()
  return records.some(
    (record) =>
      rerootAhead(record) &&
      (!record.rotation || record.rotation.builtOver.l2Address.toLowerCase() === key),
  )
}

export function balanceMoving(
  records: readonly BackupRotationRecord[],
  address: string | undefined,
): boolean {
  if (!address) return false
  const key = address.toLowerCase()
  return records.some(
    (record) =>
      movesBalance(record) &&
      (record.plan?.address.toLowerCase() === key ||
        record.rotation?.builtOver.l2Address.toLowerCase() === key),
  )
}

const chunkHeld = (chunk: MoveChunkRecord, anchor: number | undefined): boolean =>
  moveSendLanded(chunk) &&
  (!chunk.inclusion || (anchor !== undefined && chunk.inclusion.blockNumber <= anchor))

const movingInto = (records: readonly BackupRotationRecord[], address: string) =>
  records.find(
    (r) =>
      r.plan?.address.toLowerCase() === address.toLowerCase() &&
      movesBalance({ phase: r.suspended ?? r.phase, reroot: r.reroot }),
  )

export function oneKeyToRead(
  records: readonly BackupRotationRecord[],
  address: string | undefined,
): string | undefined {
  const record = address ? movingInto(records, address) : undefined
  return record?.move?.runs.length ? undefined : record?.rotation?.builtOver.l2Address
}

export function balanceToMove(
  records: readonly BackupRotationRecord[],
  address: string | undefined,
  token: string | null | undefined,
  anchor: number | undefined,
  oneKey?: readonly TokenAmount[],
): bigint {
  if (!address || !token) return 0n
  const unit = token.toLowerCase()
  const record = movingInto(records, address)
  const run = record?.move?.runs.at(-1)
  const owed = run
    ? run.chunks.filter((c) => !chunkHeld(c, anchor))
    : withReadBalances(record?.reroot?.oneKeyBalances ?? [], oneKey ?? [])
  return owed
    .filter((c) => c.token.toLowerCase() === unit)
    .reduce((total, c) => total + BigInt(c.amount), 0n)
}

export async function balanceMovingNow(
  rotations: { view: ReadonlyStore<RecordSet<BackupRotationRecord>> } | null,
  address: string,
): Promise<boolean> {
  if (!rotations) return false
  const records = await bestEffort("backupPasskey.recordsUnread", loadRecords(rotations.view))
  return !records || balanceMoving(records, address)
}

export interface BackupRotations
  extends Pick<StrictRecords<BackupRotationRecord>, "ready" | "view" | "get"> {
  apply(
    owner: string,
    event: RotationEvent,
  ): Promise<{ held: BackupRotationRecord | null; applied: boolean }>
}

export interface UnreadableRotationRow {
  phase: BackupRotationPhase | "unknown"
  outcome: FundingState | "none" | "unknown"
  unswept?: boolean
}

export interface UnreadableRotationRead extends Omit<UnreadableRotationRow, "outcome"> {
  funding: UnreadableFunding | "none" | "unknown"
}

export interface UnreadableFunding {
  outcome?: FundingState | "unknown"
  operationId?: string
  session?: string
  expiresAtMs?: number
}

const FUNDING_STATES: readonly FundingState[] = [
  "pending",
  "never-sent",
  "mined",
  "swept",
  "reverted",
  "dead",
]

function lastFunding(fundings: unknown): UnreadableRotationRead["funding"] {
  if (!Array.isArray(fundings)) return "unknown"
  if (fundings.length === 0) return "none"
  const last: unknown = fundings.at(-1)
  if (!isObj(last)) return "unknown"
  return {
    ...(last.outcome !== undefined && {
      outcome: oneOf(FUNDING_STATES, last.outcome) ? last.outcome : "unknown",
    }),
    ...(isStr(last.operationId) && { operationId: last.operationId }),
    ...(isStr(last.session) && { session: last.session }),
    ...(isNum(last.expiresAtMs) && { expiresAtMs: last.expiresAtMs }),
  }
}

function unreadableRead(v: unknown): UnreadableRotationRead {
  const row = isObj(v) ? v : {}
  return {
    phase: oneOf(BACKUP_ROTATION_PHASES, row.phase) ? row.phase : "unknown",
    funding: isObj(v) ? lastFunding(row.fundings) : "unknown",
    unswept: row.unswept === undefined ? false : row.unswept === true ? true : undefined,
  }
}

export function unreadableRow(
  { funding, ...row }: UnreadableRotationRead,
  ops: OperationIndex | undefined,
): UnreadableRotationRow {
  if (typeof funding === "string") return { ...row, outcome: funding }
  const { outcome, operationId, session, expiresAtMs } = funding
  if (outcome) return { ...row, outcome }
  if (operationId === undefined) return { ...row, outcome: "unknown" }
  if (!ops) return { ...row, outcome: "pending" }
  const entry = {
    operationId,
    ...(session !== undefined && { session }),
    ...(expiresAtMs !== undefined && { expiresAtMs }),
  }
  return { ...row, outcome: fundingState(entry, ops) }
}

const damaged = (key: string) =>
  new WalletError("backupPasskey.recordDamaged", `backup rotation ${key} is damaged`)

export function rotationRecordOf(value: unknown, key: string): BackupRotationRecord {
  if (!isRecord(value, key)) throw damaged(key)
  return value
}

export function createBackupRotations({
  db,
  after,
  onUnreadable,
}: {
  db: Database
  after?: Promise<unknown>
  onUnreadable?(row: UnreadableRotationRead): void
}): BackupRotations {
  const saved = (value: unknown, key: string): BackupRotationRecord => {
    if (isRecord(value, key)) return value
    bestEffortSync("invariant", () => onUnreadable?.(unreadableRead(value)), undefined)
    throw damaged(key)
  }
  const records = strictRecords(db, {
    prefix: "acct/backupRotations",
    version: 2,
    after,
    field: "owner",
    check: rotationRecordOf,
    checkSaved: saved,
    migrate: (from, w, store) =>
      migrateBackupRotations(from, w, store, { db, toRecord: saved, reads: isRecord }),
  })
  return {
    ready: records.ready,
    view: records.view,
    get: records.get,
    apply: (owner, event) => records.apply(owner, (current) => rotationTransition(current, event)),
  }
}
