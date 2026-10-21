import type { PrfSlot } from "@obsidion/core/types"
import { PASSKEY_ENVELOPE_BYTES } from "../../oxide/passkeyEnvelope.js"
import { RecordStorage } from "../services/bridge/RecordStorage.js"
import { BACKUP_ROTATION_STORAGE_KEY } from "./storage-constants.js"
import type { IStorageAdapter } from "./adapter.js"

/**
 * Where a backup-passkey rotation stands: the backup is created and sealed (`created`), the
 * account change is approved (`signed`), the funding is sent (`published`) and lands (`funded`),
 * is swept to the new account (`swept`), the key set is re-rooted (`rerooted`), the balance has
 * moved (`moved`), and the backup is ready (`done`, then `installed` once reported). `conflict`:
 * the account's keys changed elsewhere. `recovered`: stranded funding was recovered. `attention`:
 * stopped for a reason the user must see.
 */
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

/** Why a rotation needs attention: funding held at the deposit address, the sweep route not
 *  paying, a damaged record, or part of the balance left behind. */
export const BACKUP_ROTATION_ATTENTIONS = ["stranded", "route", "corrupt", "move"] as const
export type BackupRotationAttention = (typeof BACKUP_ROTATION_ATTENTIONS)[number]

/** The passkey being added; its envelope is dropped once the rotation is done. */
export interface BackupRotationPasskey {
  credentialId: string
  /** 64 bytes x‖y, hex. */
  pubkeyHex: string
  /** The master key sealed under this passkey's PRF, hex; absent from `done` on. */
  envelopeHex?: string
  /** The WebAuthn user handle it was created with, base64url; the identity map takes it at install. */
  userHandle: string
  prfSlot: PrfSlot
  prfAaguid?: string
  securityKey: boolean
  transports?: readonly string[]
}

/** What the approved change needs, shown on the Fund screen and kept for a resume. */
export interface BackupRotationPlan {
  /** The two-key account the balance moves to. */
  address: string
  /** Atomic token units, as decimal strings. */
  fundingAmount: string
  credited: string
  /** Prompts now, then prompts to move the balance. */
  approvals: number
  moves: number
}

/** The approved account change as the settlement submits it; opaque to the UI, kept from `signed` until `done`. */
export interface BackupRotationApproval {
  /** The prepared user operation, hex. */
  operation: string
  /** The root key's signature over it, hex. */
  signature: string
}

export interface BackupRotationRecord {
  /** The L1 account the backup is installed on; the record key. */
  owner: string
  attemptId: string
  phase: BackupRotationPhase
  attention?: BackupRotationAttention
  backup: BackupRotationPasskey
  plan?: BackupRotationPlan
  approval?: BackupRotationApproval
  /** Set as a send is attempted, before it goes out; from then on the attempt cannot be cancelled
   *  or started over, whatever became of the send. */
  funding?: { sentAt: number }
  /** The move's progress, chunks included so far out of the plan's. */
  moved?: { included: number; total: number }
  createdAt: number
  updatedAt: number
}

const PRF_SLOTS: readonly PrfSlot[] = ["first", "second"]
/** Phases past the settlement: the envelope and the approval have left the record. */
const TERMINAL: readonly BackupRotationPhase[] = ["done", "installed"]
/** Phases between the approval and the settlement's end, where the approved operation is kept. */
const APPROVED: readonly BackupRotationPhase[] = [
  "signed",
  "published",
  "funded",
  "swept",
  "rerooted",
  "moved",
]
/** Phases a record reaches only through an approved plan. */
const PLANNED: readonly BackupRotationPhase[] = [...APPROVED, ...TERMINAL]

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === "string"
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
const isDecimal = (v: unknown): v is string => typeof v === "string" && /^\d+$/.test(v)
const isHexBytes = (v: unknown, bytes: number): v is string =>
  typeof v === "string" && v.length === 2 * bytes && /^[0-9a-f]+$/i.test(v)
const oneOf = <T extends string>(set: readonly T[], v: unknown): v is T => set.includes(v as T)

function isPlan(v: unknown): v is BackupRotationPlan {
  return (
    isObj(v) &&
    isStr(v.address) &&
    isDecimal(v.fundingAmount) &&
    isDecimal(v.credited) &&
    isNum(v.approvals) &&
    isNum(v.moves)
  )
}

const isApproval = (v: unknown): v is BackupRotationApproval =>
  isObj(v) && isStr(v.operation) && isStr(v.signature)

/** Whether a saved value is a record every reader can act on, stored under its own key. */
function isRecord(v: unknown, key: string): v is BackupRotationRecord {
  if (!isObj(v) || !isStr(v.owner) || v.owner.toLowerCase() !== key) return false
  if (!isStr(v.attemptId) || !oneOf(BACKUP_ROTATION_PHASES, v.phase)) return false
  if (v.phase === "attention" || v.attention !== undefined) {
    if (!oneOf(BACKUP_ROTATION_ATTENTIONS, v.attention)) return false
  }
  const b = v.backup
  if (!isObj(b) || !isStr(b.credentialId) || !isStr(b.pubkeyHex) || !isStr(b.userHandle))
    return false
  if (!oneOf(PRF_SLOTS, b.prfSlot) || typeof b.securityKey !== "boolean") return false
  if (
    b.envelopeHex === undefined
      ? !TERMINAL.includes(v.phase)
      : !isHexBytes(b.envelopeHex, PASSKEY_ENVELOPE_BYTES)
  )
    return false
  if (v.plan === undefined ? PLANNED.includes(v.phase) : !isPlan(v.plan)) return false
  if (v.approval === undefined ? APPROVED.includes(v.phase) : !isApproval(v.approval)) return false
  if (v.funding !== undefined && !(isObj(v.funding) && isNum(v.funding.sentAt))) return false
  if (v.moved !== undefined && !(isObj(v.moved) && isNum(v.moved.included) && isNum(v.moved.total)))
    return false
  return isNum(v.createdAt) && isNum(v.updatedAt)
}

/** The saved records could not be read; nothing is added or changed over them until a read lands. */
export class BackupRotationUnreadableError extends Error {
  constructor() {
    super("backup rotation: saved records unreadable")
    this.name = "BackupRotationUnreadableError"
  }
}

/** A pending rotation per account, kept until it is done or cancelled. Writes are strict: a caller
 *  acts on a record only once it is saved. Reads fail closed: storage that cannot be read never
 *  passes for empty, so no add starts over a record it cannot see. */
export class BackupRotationStore {
  private readonly store: RecordStorage<BackupRotationRecord>

  constructor(storage: IStorageAdapter) {
    this.store = new RecordStorage<BackupRotationRecord>({
      storage,
      storageKey: BACKUP_ROTATION_STORAGE_KEY,
      keyOf: (record) => record.owner.toLowerCase(),
      label: "BackupRotationStore",
      strict: true,
      retryLoadOnReadError: true,
      // A saved value of the wrong shape leaves the whole store unreadable rather than crashing a reader.
      normalize: (record, key) => {
        if (!isRecord(record, key)) throw new Error("not a rotation record")
        return record
      },
    })
  }

  private async ready(): Promise<void> {
    await this.store.load()
    if (!this.store.isLoaded()) throw new BackupRotationUnreadableError()
  }

  async get(owner: string): Promise<BackupRotationRecord | null> {
    await this.ready()
    return this.store.getByKey(owner.toLowerCase())
  }

  async list(): Promise<BackupRotationRecord[]> {
    await this.ready()
    return this.store.list()
  }

  async put(record: BackupRotationRecord): Promise<void> {
    await this.ready()
    await this.store.setRecord(record.owner.toLowerCase(), record)
  }

  /**
   * Read-modify-write under the owner's key in one step, so a change decided over a stale copy is
   * never written. `change` returns null to leave the record as it is. Resolves to what the store
   * holds afterwards.
   */
  async update(
    owner: string,
    change: (current: BackupRotationRecord | null) => BackupRotationRecord | null,
  ): Promise<BackupRotationRecord | null> {
    await this.ready()
    return this.store.updateRecord(owner.toLowerCase(), change)
  }

  async remove(owner: string): Promise<void> {
    await this.ready()
    await this.store.removeByKey(owner.toLowerCase())
  }

  /** Drops the owner's record only while it still passes `when`, read at the moment of removal. */
  async removeIf(
    owner: string,
    when: (current: BackupRotationRecord) => boolean,
  ): Promise<boolean> {
    await this.ready()
    return this.store.removeByKeyIf(owner.toLowerCase(), when)
  }

  onChanged(listener: (records: BackupRotationRecord[]) => void): () => void {
    return this.store.onListChanged(listener)
  }
}
