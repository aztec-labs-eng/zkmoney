// import { z } from "zod"

// // ---------------------------------------------------------------------------
// // Enums
// // ---------------------------------------------------------------------------

// export const AuthoritativeStatus = {
//   Unknown: "unknown",
//   NonAuthoritative: "non_authoritative",
//   Authoritative: "authoritative",
// } as const
// export type AuthoritativeStatus =
//   (typeof AuthoritativeStatus)[keyof typeof AuthoritativeStatus]

// export const ProvenanceType = {
//   Deposit: "deposit",
//   Receipt: "receipt",
//   ChangeDerived: "change_derived",
// } as const
// export type ProvenanceType = (typeof ProvenanceType)[keyof typeof ProvenanceType]

// export const NoteLiveness = {
//   Active: "active",
//   Nullified: "nullified",
// } as const
// export type NoteLiveness = (typeof NoteLiveness)[keyof typeof NoteLiveness]

// export const VerificationStatus = {
//   Pending: "pending",
//   Valid: "valid",
//   Invalid: "invalid",
// } as const
// export type VerificationStatus =
//   (typeof VerificationStatus)[keyof typeof VerificationStatus]

// // ---------------------------------------------------------------------------
// // Runtime types (in-memory, rich)
// // ---------------------------------------------------------------------------

// /**
//  * Facts about a single note as observed from PXE.
//  * This is NOT stored in the local ledger KV store — it is queried at runtime.
//  */
// export interface NoteFacts {
//   /** Global note-hash-tree leaf index (`NoteDao.index`). */
//   noteIndex: bigint
//   /** Inner (non-unique, non-siloed) note hash (`NoteDao.noteHash`). */
//   noteHashInner: string
//   /** Decoded note value (u128, from `NoteDao.note.items[0]`). */
//   amount: bigint
//   /** Decoded receipt join key (from `NoteDao.note.items[1]`). Fr hex. */
//   receiptId: string
//   /** L2 block in which the note was included. */
//   l2BlockNumber: number
//   /** Whether PXE considers this note active or nullified. */
//   status: NoteLiveness
// }

// // ---------------------------------------------------------------------------
// // Stored types (KV-serializable — all fields are JSON-safe primitives)
// // ---------------------------------------------------------------------------

// /** Obsidion-specific annotation for a note, stored in the local ledger KV store. */
// export interface NoteAnnotation {
//   /** `NoteDao.index` as decimal string (bigint is not a valid KV Key). */
//   noteIndex: string
//   /** Inner note hash, Fr hex string. */
//   noteHashInner: string
//   /** Receipt join key, Fr hex string. "0x0…0" for non-receipt notes. */
//   receiptId: string
//   authoritativeStatus: AuthoritativeStatus
//   provenanceType: ProvenanceType
//   /** L2 block number when the authoritative decision was made (optional). */
//   decidedAtCheckpoint?: number
// }

// /** A transfer receipt record, stored in the local ledger KV store. */
// export interface ReceiptRecord {
//   /** Unique receipt identifier, Fr hex string. */
//   receiptId: string
//   /** Inner note hash that this receipt binds to, Fr hex string. */
//   noteHashInner: string
//   /** Transfer amount as decimal string. */
//   amount: string
//   /** Recipient's user_id, Fr hex string. */
//   recipientUserId: string
//   /** SHA-256 hash of sender's Aztec master tagging public key, Fr hex string. */
//   senderTpkMHash: string
//   /** SHA-256 hash of the sender's P256 public key, Fr hex string. */
//   senderKeyHash: string
//   /** Sender's P256 public key (64 bytes, x||y), hex-encoded. */
//   senderPubKeyHex: string
//   /** ECDSA P256 signature (65 bytes, r||s||v), hex-encoded. */
//   ecdsaSigHex: string
//   verificationStatus: VerificationStatus
//   verificationError?: string
// }

// /** Balance computation result. */
// export interface BalanceResult {
//   /** Sum of all active notes (PXE view). */
//   uxSpendable: bigint
//   /** Sum of active notes that have an `authoritative` annotation. */
//   authoritativeSpendable: bigint
// }

// // ---------------------------------------------------------------------------
// // Zod schemas (runtime validation for values loaded from KV store)
// // ---------------------------------------------------------------------------

// const authoritativeStatusValues = Object.values(AuthoritativeStatus) as [
//   AuthoritativeStatus,
//   ...AuthoritativeStatus[],
// ]
// const provenanceTypeValues = Object.values(ProvenanceType) as [
//   ProvenanceType,
//   ...ProvenanceType[],
// ]
// const verificationStatusValues = Object.values(VerificationStatus) as [
//   VerificationStatus,
//   ...VerificationStatus[],
// ]

// export const NoteAnnotationSchema = z.object({
//   noteIndex: z.string(),
//   noteHashInner: z.string(),
//   receiptId: z.string(),
//   authoritativeStatus: z.enum(authoritativeStatusValues),
//   provenanceType: z.enum(provenanceTypeValues),
//   decidedAtCheckpoint: z.number().optional(),
// })

// export const ReceiptRecordSchema = z.object({
//   receiptId: z.string(),
//   noteHashInner: z.string(),
//   amount: z.string(),
//   recipientUserId: z.string(),
//   senderTpkMHash: z.string(),
//   senderKeyHash: z.string(),
//   senderPubKeyHex: z.string(),
//   ecdsaSigHex: z.string(),
//   verificationStatus: z.enum(verificationStatusValues),
//   verificationError: z.string().optional(),
// })
