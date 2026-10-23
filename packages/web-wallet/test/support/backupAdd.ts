import { MSK_PRF_SALT } from "@obsidion/core/constants"
import {
  BackupRotationStore,
  fundingLocalId,
  moveProgress,
  type BackupRotationRecord,
} from "@obsidion/front-core"
import type { Address } from "viem"
import type {
  BackupAddDeps,
  RotationSteps,
  Settlement,
} from "../../src/features/backupPasskey/backupPasskeyAdd"
import { DEMO_ROTATION, demoRotation } from "../../src/features/backupPasskey/demoRotation"
import type { BackupCreationDriver } from "../../src/platform/auth/backupCreation"
import { FakePasskeyCeremony, MemoryStorage } from "./fakePasskeyCeremony"

export const OWNER = `0x${"11".repeat(20)}` as Address
export const MASTER_KEY = new Uint8Array(32).fill(7)
export const ROOT_PUBKEY = "aa".repeat(64)

/** Creates on the fake and hands back the PRF the creation returned, kept aside for the test. */
export const fakeDriver =
  (seen: { prf?: Uint8Array }): BackupCreationDriver =>
  async (ceremony, options) => {
    const created = await ceremony.create({
      rpId: options.rpId,
      rpName: options.rpName,
      userName: options.userName,
      prfFirstSalt: MSK_PRF_SALT,
      ...(options.signal ? { signal: options.signal } : {}),
    })
    if (!created.prfFirst) throw new Error("fake returned no PRF")
    seen.prf = new Uint8Array(created.prfFirst)
    return {
      created,
      slot: "first",
      prfOutput: created.prfFirst,
      securityKey: false,
      facts: { provider: "unknown" },
    }
  }

export function makeBackupAddDeps(
  opts: {
    driver?: BackupCreationDriver
    quote?: RotationSteps["quote"]
    fund?: Settlement["fund"]
    watch?: Settlement["watch"]
    seal?: BackupAddDeps["seal"]
    storage?: MemoryStorage
    store?: BackupRotationStore
  } = {},
) {
  const storage = opts.storage ?? new MemoryStorage()
  const store = opts.store ?? new BackupRotationStore(storage)
  const ceremony = new FakePasskeyCeremony()
  const seen: { prf?: Uint8Array } = {}
  const outcomes: ("succeeded" | "failed")[] = []
  const { steps, settlement } = demoRotation({
    deriveAddress: async (pubkeys) => `0x${pubkeys.length}${"ab".repeat(31)}`,
    tick: 0,
  })
  const driver = opts.driver ?? fakeDriver(seen)
  let now = 1_000
  const deps: BackupAddDeps = {
    owner: OWNER,
    masterKey: () => new Uint8Array(MASTER_KEY),
    rootPubkeyHex: ROOT_PUBKEY,
    create: (c, observe, signal) =>
      driver(c, {
        posture: "laptop",
        rpId: "localhost",
        rpName: "zk.money",
        userName: "brave-otter-42",
        challengeForChained: () => new Uint8Array(32),
        observe,
        ...(signal ? { signal } : {}),
      }),
    track: async (run) => {
      try {
        const result = await run(ceremony, () => {})
        outcomes.push("succeeded")
        return result
      } catch (err) {
        outcomes.push("failed")
        throw err
      }
    },
    store,
    steps: { ...steps, ...(opts.quote ? { quote: opts.quote } : {}) },
    settlement: {
      ...settlement,
      ...(opts.fund ? { fund: opts.fund } : {}),
      ...(opts.watch ? { watch: opts.watch } : {}),
    },
    ...(opts.seal ? { seal: opts.seal } : {}),
    now: () => ++now,
    attemptId: () => "attempt-1",
    session: "life-1",
  }
  return { deps, store, storage, ceremony, seen, outcomes }
}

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
  createdRecord({
    phase: "signed",
    plan: {
      address: `0x2${"ab".repeat(31)}`,
      fundingAmount: (2n * 10n ** 18n).toString(),
      credited: ((14n * 10n ** 18n) / 10n).toString(),
      approvals: 1,
      moves: 2,
    },
    rotation: DEMO_ROTATION,
    ...over,
  })

/** A record whose funding was sent at `sentAt`. */
export const sent = (sentAt = 5): Pick<BackupRotationRecord, "fundings"> => ({
  fundings: [
    {
      attemptId: "attempt-1",
      localId: fundingLocalId("attempt-1"),
      sentAt,
      session: "life-1",
      outcome: "pending",
    },
  ],
})

/** The phase with the move's progress, as the tests list what a watch wrote. */
export const phaseLine = (r: BackupRotationRecord): string => {
  const moved = moveProgress(r)
  return moved ? `${r.phase} ${moved.included}/${moved.total}` : r.phase
}
