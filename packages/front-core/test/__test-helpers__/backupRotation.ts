import {
  createBackupRotations,
  fundingLocalId,
  type BackupFunding,
  type BackupRotationRecord,
  type BackupRotations,
  type BackupRotationStored,
  type UnreadableRotationRead,
} from "../../src/engine/backup/backupRotations"
import type {
  OperationRecord,
  OperationState,
} from "../../src/engine/operations/operationTransition"
import type { Database } from "../../src/engine/store/database"
import { encodeRecord, loadRecords } from "../../src/engine/store/persistentStore"

export const OWNER = "0xAbCdEf0000000000000000000000000000001234"
export const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`
export const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as `0x${string}`
export const SIPA = addr(20)
export const TWO_KEY = word(0x2b)

export const storedRotation = (over: Partial<BackupRotationStored> = {}): BackupRotationStored => ({
  owner: addr(1),
  intent: {
    rollupVersion: "6",
    recipientCommitment: word(5),
    owner: addr(1),
    nonce: "7",
    accountGasLimits: word(8),
    record: {
      l2Address: TWO_KEY,
      rollupVersion: "6",
      sharedSecretCommitment: word(11),
      resolverOperator: addr(13),
    },
    namePortalRecipient: TWO_KEY,
    key: { qx: word(21), qy: word(22) },
    metadata: "0x0134",
  },
  sharedSecretSalt: word(9),
  nonce: "7",
  builtOver: {
    l2Address: word(10),
    rollupVersion: "6",
    sharedSecretCommitment: word(11),
    resolverOperator: addr(13),
  },
  expectedKeys: [{ key: { qx: word(14), qy: word(15) }, metadata: "0x" }],
  implementation: addr(16),
  deployArgs: {
    implementation: addr(16),
    intentHash: word(17),
    recoveryCommitment: word(18),
    rollupVersion: "6",
    resweepable: false,
    forwardingTable: addr(19),
  },
  sipa: SIPA,
  add: { pubkey: { qx: word(21), qy: word(22) }, credentialId: "0x2324", envelope: "0x25" },
  signature: "0x26",
  ...over,
})

/** A funding sent this life: its hash went out, expiring at 99. */
export const funding = (over: Partial<BackupFunding> = {}): BackupFunding => ({
  ...unsentFunding(),
  session: "life-1",
  expiresAtMs: 99,
  ...over,
})

/** A funding that never went out: no hash, and no life of the wallet left behind it. */
export const unsentFunding = (over: Partial<BackupFunding> = {}): BackupFunding => ({
  attemptId: "attempt-1",
  localId: fundingLocalId("attempt-1"),
  operationId: "withdraw-attempt-1",
  ...over,
})

/** The withdraw Operation of `f`, started at 5: `state`, with its hash once the node took it. */
export const fundingOp = (
  f: Pick<BackupFunding, "operationId">,
  state: OperationState = "sent",
  over: Partial<OperationRecord> = {},
): OperationRecord =>
  ({
    operationId: f.operationId,
    flow: "withdraw",
    summary: "",
    state,
    startedAt: 5,
    ...(state !== "local" && { txHash: word(30) }),
    ...((state === "settled" || state === "failed") && { endedAt: 6 }),
    ...over,
  } as OperationRecord)

export const PLAN = {
  address: TWO_KEY,
  fundingAmount: "2000",
  credited: "1400",
  approvals: 1,
  moves: 2,
}

/** A `created` record, with a signed rotation and plan added by the overrides when a later phase needs them. */
export const rotationRecord = (over: Partial<BackupRotationRecord> = {}): BackupRotationRecord => ({
  owner: OWNER,
  attemptId: "attempt-1",
  phase: "created",
  backup: {
    credentialId: "backup-credential",
    pubkeyHex: "ab".repeat(64),
    envelopeHex: "01".repeat(62),
    userHandle: "YnJhdmUtb3R0ZXI",
    prfSlot: "first",
    securityKey: false,
  },
  fundings: [],
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

/** A record at `phase` with everything a signed record carries. */
export const signedRecord = (
  phase: BackupRotationRecord["phase"],
  over: Partial<BackupRotationRecord> = {},
): BackupRotationRecord =>
  rotationRecord({ phase, plan: PLAN, rotation: storedRotation(), fromBlock: 50, ...over })

/** The account's rotations, with a test's writes beside the store's own. */
export interface SeededRotations extends BackupRotations {
  /** Writes `record`'s row through the Database, as another writer would: no Transition runs. */
  put(record: BackupRotationRecord): Promise<void>
  /** Deletes the owner's row through the Database. */
  remove(owner: string): Promise<void>
}

/**
 * The rotations over `db`. A test seeds any state with `put`, and the store reads the row as a
 * commit to its records, the same as one it wrote.
 */
export function seededRotations(
  db: Database,
  onUnreadable?: (row: UnreadableRotationRead) => void,
): SeededRotations {
  const store = createBackupRotations({ db, now: () => 0, ...(onUnreadable && { onUnreadable }) })
  const row = async (owner: string, raw?: string) => {
    // Read first, as the store reads before its own writes, so its view holds the records.
    await loadRecords(store.view)
    const key = `acct/backupRotations/${owner.toLowerCase()}`
    await db.write(async (w) => (raw === undefined ? w.remove(key) : w.put(key, raw)))
  }
  return {
    ...store,
    put: (record) => row(record.owner, encodeRecord(record)),
    remove: (owner) => row(owner),
  }
}
