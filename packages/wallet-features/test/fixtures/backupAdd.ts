/** A backup passkey add's records, and the passkey port the screen reads, for node tests. */
import {
  fundingLocalId,
  type BackupRotationRecord,
  type BackupRotationStored,
} from "@obsidion/front-core/headless"
import type { BackupScreenPasskey } from "../../src/flows/backupPasskey/backupScreen"

type Hex = `0x${string}`

const DAI = 10n ** 18n

export const OWNER = `0x${"11".repeat(20)}` as Hex
export const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex
export const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
export const SIPA = addr(20)
export const TWO_KEY = word(0x2b)

/** A passkey manager's AAGUID, and the name the port gives it. */
export const BITWARDEN = { aaguid: "d548826e-79b4-db40-a3d8-11116f7e8349", name: "Bitwarden" }

/** A passkey prompt the user closed, as the port tells it apart. */
export class ClosedPrompt extends Error {}

/** The browser's passkey rules as the screen reads them: a closed prompt, and one manager's name. */
export const BACKUP_PASSKEY: BackupScreenPasskey = {
  isCancelled: (error) => error instanceof ClosedPrompt,
  written: () => false,
  backupRefusal: () => undefined,
  providerName: (aaguid) => (aaguid === BITWARDEN.aaguid ? BITWARDEN.name : undefined),
}

export const PLAN = {
  address: TWO_KEY,
  fundingAmount: (2n * DAI).toString(),
  deposited: ((18n * DAI) / 10n).toString(),
  credited: ((14n * DAI) / 10n).toString(),
  approvals: 1,
  moves: 2,
}

/** A signed change as the store keeps it. */
export const storedRotation = (over: Partial<BackupRotationStored> = {}): BackupRotationStored => ({
  owner: OWNER,
  intent: {
    rollupVersion: "6",
    recipientCommitment: word(5),
    owner: OWNER,
    nonce: "7",
    accountGasLimits: word(8),
    record: {
      l2Address: TWO_KEY,
      rollupVersion: "6",
      publicKey: { x: "11", y: "12" },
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
    publicKey: { x: "11", y: "12" },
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

export const createdRecord = (over: Partial<BackupRotationRecord> = {}): BackupRotationRecord => ({
  owner: OWNER,
  attemptId: "attempt-1",
  phase: "created",
  backup: {
    credentialId: "backup-credential",
    pubkeyHex: "bb".repeat(64),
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

export const signedRecord = (over: Partial<BackupRotationRecord> = {}): BackupRotationRecord =>
  createdRecord({ phase: "signed", plan: PLAN, rotation: storedRotation(), fromBlock: 50, ...over })

/** A record whose funding was sent at `sentAt`. */
export const sent = (
  sentAt = 5,
  over: Partial<BackupRotationRecord["fundings"][number]> = {},
): Pick<BackupRotationRecord, "fundings"> => ({
  fundings: [
    {
      attemptId: "attempt-1",
      localId: fundingLocalId("attempt-1"),
      sentAt,
      session: "life-1",
      txHash: word(0x101),
      expiresAtMs: 5000,
      outcome: "pending",
      ...over,
    },
  ],
})
