import { z } from "zod"

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const AuthoritativeStatus = {
  Unknown: "unknown",
  NonAuthoritative: "non_authoritative",
  Authoritative: "authoritative",
} as const
export type AuthoritativeStatus = (typeof AuthoritativeStatus)[keyof typeof AuthoritativeStatus]

export const ProvenanceType = {
  Deposit: "deposit",
  Receipt: "receipt",
  ChangeDerived: "change_derived",
} as const
export type ProvenanceType = (typeof ProvenanceType)[keyof typeof ProvenanceType]

export const NoteLiveness = {
  Active: "active",
  Nullified: "nullified",
} as const
export type NoteLiveness = (typeof NoteLiveness)[keyof typeof NoteLiveness]

export const VerificationStatus = {
  Pending: "pending",
  Valid: "valid",
  Invalid: "invalid",
} as const
export type VerificationStatus = (typeof VerificationStatus)[keyof typeof VerificationStatus]

export const TransferVerificationStatus = {
  Pending: "pending",
  Verified: "verified",
  Failed: "failed",
} as const
export type TransferVerificationStatus =
  (typeof TransferVerificationStatus)[keyof typeof TransferVerificationStatus]

// ---------------------------------------------------------------------------
// Runtime types (in-memory, rich)
// ---------------------------------------------------------------------------

/**
 * Facts about a single note as observed from PXE.
 * This is NOT stored in the local ledger KV store — it is queried at runtime.
 */
export interface NoteFacts {
  /** Global note-hash-tree leaf index (`NoteDao.index`). */
  noteIndex: bigint
  /** Inner (non-unique, non-siloed) note hash (`NoteDao.noteHash`). */
  noteHashInner: string
  /** Decoded note value (u128, from `NoteDao.note.items[0]`). */
  amount: bigint
  /** L2 block in which the note was included. */
  l2BlockNumber: number
  /** Whether PXE considers this note active or nullified. */
  status: NoteLiveness
}

// ---------------------------------------------------------------------------
// Stored types (KV-serializable — all fields are JSON-safe primitives)
// ---------------------------------------------------------------------------

/** Obsidion-specific annotation for a note, stored in the local ledger KV store.
 *  Keyed by `noteHashInner` (reorg-stable) rather than `noteIndex` (ephemeral). */
export interface NoteAnnotation {
  /** Inner note hash, Fr hex string. Primary key (reorg-stable). */
  noteHashInner: string
  authoritativeStatus: AuthoritativeStatus
  provenanceType: ProvenanceType
  /** L2 block number of the note — used as the rollback boundary. */
  decidedAtCheckpoint: number
  /** `NoteDao.index` as decimal string. Debug metadata; may be stale after reorg. */
  noteIndex?: string
}

/** A transfer receipt record, stored in the local ledger KV store.
 *  Keyed by `noteHashInner` (reorg-stable). */
export interface ReceiptRecord {
  /** Inner note hash that this receipt binds to, Fr hex string. Primary key. */
  noteHashInner: string
  /** Transfer amount as decimal string. */
  amount: string
  /** Recipient's user_id, Fr hex string. */
  recipientUserId: string
  /** SHA-256 hash of sender's Aztec master tagging public key, Fr hex string. */
  senderTpkMHash: string
  /** SHA-256 hash of the sender's P256 public key, Fr hex string. */
  senderKeyHash: string
  /** Sender's P256 public key (64 bytes, x||y), hex-encoded. */
  senderPubKeyHex: string
  /** ECDSA P256 signature (65 bytes, r||s||v), hex-encoded. */
  ecdsaSigHex: string
  /**
   * L1 block number the sender observed right before signing the receipt.
   * Enables the recipient to verify that if the sender was later revoked,
   * the revocation occurred after this block (TOCTOU mitigation).
   * Stored as decimal string for JSON safety.
   */
  l1BlockNumber: string
  verificationStatus: VerificationStatus
  verificationError?: string
}

/** Balance computation result. */
export interface BalanceResult {
  /** Sum of all active notes (PXE view). */
  uxSpendable: bigint
  /** Sum of active notes that have an `authoritative` annotation. */
  authoritativeSpendable: bigint
}

/**
 * Tracks an outgoing transfer initiated by the sender.
 * Persisted at send time (before mining) so it survives app restarts.
 * Used by `markNoteChangeNote` to verify the change note via hash matching.
 */
export interface TransactionRecord {
  txHash: string
  /** Fr hex — precomputed noteHashInner of the recipient note (primary key). */
  recipientNoteHashInner: string
  /** Fr hex[] — noteHashInners of notes selected as inputs. */
  inputNoteHashes: string[]
  /** Decimal string — sum of input note amounts. */
  inputTotal: string
  /** Decimal string — amount sent to recipient. */
  transferAmount: string
  /** Decimal string — expected change (inputTotal - transferAmount). */
  expectedChange: string
  status: TransferVerificationStatus
  /**
   * Fr hex — precomputed at record time via `computeUintNoteHashInner` using
   * the shared `noteRandomness` and the sender's address.
   * `undefined` when `expectedChange === "0"` (no change note created).
   * Never cleared by rollback (it is a deterministic precomputation).
   */
  changeNoteHashInner?: string
  /** L2 block — set after verification, cleared on rollback. */
  verifiedAtBlock?: number
}

/** Summary returned by `reconcilePendingTransfers`. */
export interface ReconcileResult {
  verified: number
  stillPending: number
  failed: number
}

// ---------------------------------------------------------------------------
// Zod schemas (runtime validation for values loaded from KV store)
// ---------------------------------------------------------------------------

const authoritativeStatusValues = Object.values(AuthoritativeStatus) as [
  AuthoritativeStatus,
  ...AuthoritativeStatus[],
]
const provenanceTypeValues = Object.values(ProvenanceType) as [ProvenanceType, ...ProvenanceType[]]
const verificationStatusValues = Object.values(VerificationStatus) as [
  VerificationStatus,
  ...VerificationStatus[],
]
const transferVerificationStatusValues = Object.values(TransferVerificationStatus) as [
  TransferVerificationStatus,
  ...TransferVerificationStatus[],
]

export const NoteAnnotationSchema = z.object({
  noteHashInner: z.string(),
  authoritativeStatus: z.enum(authoritativeStatusValues),
  provenanceType: z.enum(provenanceTypeValues),
  decidedAtCheckpoint: z.number(),
  noteIndex: z.string().optional(),
})

export const ReceiptRecordSchema = z.object({
  noteHashInner: z.string(),
  amount: z.string(),
  recipientUserId: z.string(),
  senderTpkMHash: z.string(),
  senderKeyHash: z.string(),
  senderPubKeyHex: z.string(),
  ecdsaSigHex: z.string(),
  l1BlockNumber: z.string(),
  verificationStatus: z.enum(verificationStatusValues),
  verificationError: z.string().optional(),
})

export const TransactionRecordSchema = z.object({
  txHash: z.string(),
  recipientNoteHashInner: z.string(),
  inputNoteHashes: z.array(z.string()),
  inputTotal: z.string(),
  transferAmount: z.string(),
  expectedChange: z.string(),
  status: z.enum(transferVerificationStatusValues),
  changeNoteHashInner: z.string().optional(),
  verifiedAtBlock: z.number().optional(),
})
