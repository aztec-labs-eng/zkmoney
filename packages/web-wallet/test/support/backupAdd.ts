import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { MSK_PRF_SALT } from "@obsidion/core/constants"
import {
  createOperations,
  fundingFits,
  fundingLocalId,
  memoryBackend,
  openDatabase,
  moveProgress,
  persistedRotation,
  sealMasterKey,
  unreadDeposits,
  type BackupRotationRecord,
  type BackupRotationStored,
  type MemoryBackend,
  type FundingRow,
  type SipaDeposit,
  type SweepSeen,
  type WithdrawalSpeedupEstimate,
  type FasterWithdrawal,
  type FasterWithdrawalQuote,
  type Operations,
} from "@obsidion/front-core"
import {
  bytesToBase64Url,
  isPasskeyCancelled,
  passkeyWritten,
  providerNameFor,
} from "@obsidion/passkey-web"
import {
  RECOVERY_LOG_FIELDS,
  type PersistedRotationVerdict,
  type RecoveryEntry,
  type SpendShape,
} from "@obsidion/sdk"
import type { Address } from "viem"
import { vi } from "vitest"
import type { BackupAddDeps } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyAdd"
import type { BackupFlowDeps } from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import type { BackupScreenPasskey } from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"
import type { EntryConditions } from "@obsidion/wallet-features/backupPasskey/backupPasskeyEntry"
import type { BackupCreationDriver } from "../../src/platform/auth/backupCreation"
import { FakePasskeyCeremony } from "./fakePasskeyCeremony"
import {
  seededRotations,
  type SeededRotations,
} from "../../../front-core/test/__test-helpers__/backupRotation"
import { moveTries } from "../../../front-core/test/__test-helpers__/moveTries"
import { FAST_RELEASE } from "../../../wallet-features/test/fixtures/fastRelease"

export type { SeededRotations }

export const OWNER = `0x${"11".repeat(20)}` as Address
export const MASTER_KEY = new Uint8Array(32).fill(7)
export const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address
export const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as `0x${string}`
export const SIPA = addr(20)
export const TWO_KEY = word(0x2b)
const DAI = 10n ** 18n

/** An add entry that nothing holds. */
export const ENTRY_READY: EntryConditions = {
  sessionIsRoot: true,
  verified: true,
  registering: false,
  routeLive: true,
  savingsMoving: false,
  withdrawalInFlight: false,
  historicBalance: false,
  upgradeUnfinished: false,
  balance: 10n * DAI,
  fundingAmount: 2n * DAI,
  credited: (14n * DAI) / 10n,
  chunk: { kind: "fits" },
  plan: true,
  usesLeft: true,
}

/** An account's rotations over `backend`: a store over the same backend is a reload. */
export const testRotations = (backend: MemoryBackend = memoryBackend()): SeededRotations =>
  seededRotations(openDatabase(backend))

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

/**
 * A fixed recovery pointer. Sealing a real one hashes its tag in Barretenberg, which refuses jsdom's
 * typed arrays; the codec is covered in the sdk.
 */
const sealPointerStub = async (): Promise<RecoveryEntry> => ({
  tag: new Fr(1n),
  payload: Array.from({ length: RECOVERY_LOG_FIELDS }, () => new Fr(2n)),
})

export function makeBackupAddDeps(
  opts: {
    driver?: BackupCreationDriver
    seal?: BackupAddDeps["seal"]
    backend?: MemoryBackend
    store?: SeededRotations
    upgradeUnfinished?: boolean
  } = {},
) {
  const backend = opts.backend ?? memoryBackend()
  const store = opts.store ?? testRotations(backend)
  const ceremony = new FakePasskeyCeremony()
  const seen: { prf?: Uint8Array } = {}
  const outcomes: ("succeeded" | "failed")[] = []
  const driver = opts.driver ?? fakeDriver(seen)
  let now = 1_000
  const deps: BackupAddDeps = {
    owner: OWNER,
    masterKey: () => new Uint8Array(MASTER_KEY),
    create: async (save, signal) => {
      try {
        const created = await driver(ceremony, {
          posture: "laptop",
          rpId: "localhost",
          rpName: "zk.money",
          userName: "brave-otter-42",
          challengeForChained: () => new Uint8Array(32),
          observe: () => {},
          ...(signal ? { signal } : {}),
        })
        const result = await save(created)
        outcomes.push("succeeded")
        return result
      } catch (err) {
        outcomes.push("failed")
        throw err
      }
    },
    passkey: { base64Url: bytesToBase64Url },
    store,
    upgradeUnfinished: () => opts.upgradeUnfinished ?? false,
    seal: opts.seal ?? sealMasterKey,
    sealPointer: sealPointerStub,
    now: () => ++now,
    attemptId: () => "attempt-1",
  }
  return { deps, store, backend, ceremony, seen, outcomes }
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

export const PLAN = {
  address: TWO_KEY,
  fundingAmount: (2n * DAI).toString(),
  deposited: ((18n * DAI) / 10n).toString(),
  credited: ((14n * DAI) / 10n).toString(),
  approvals: 1,
  moves: 2,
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
  createdRecord({ phase: "signed", plan: PLAN, rotation: storedRotation(), fromBlock: 50, ...over })

/** A record whose funding went out; {@link paid} writes the withdraw Operation that holds its hash. */
export const sent = (
  over: Partial<BackupRotationRecord["fundings"][number]> = {},
): Pick<BackupRotationRecord, "fundings"> => ({
  fundings: [
    {
      attemptId: "attempt-1",
      localId: fundingLocalId("attempt-1"),
      operationId: "withdraw-attempt-1",
      session: "life-1",
      expiresAtMs: 5000,
      ...over,
    },
  ],
})

/**
 * The withdraw Operation of {@link sent}'s funding, begun at `startedAt` and sent with the hash the
 * fake world mints first. A store an earlier test wrote takes the funding's own `operationId`.
 */
export async function paid(
  operations: Pick<Operations, "begin" | "apply" | "release">,
  startedAt = 5,
  operationId = "withdraw-attempt-1",
): Promise<void> {
  await operations.begin({ operationId, flow: "withdraw", summary: "" }, startedAt)
  await operations.apply(operationId, { type: "sent", txHash: word(0x101) })
  operations.release(operationId)
}

/** The phase with the move's progress, as the tests list what a resume wrote. */
export const phaseLine = (r: BackupRotationRecord): string => {
  const moved = moveProgress(r)
  return moved ? `${r.phase} ${moved.included}/${moved.total}` : r.phase
}

export const receipt = (status: TxStatus, reverted = false, block = 9) => ({
  status,
  executionResult: reverted ? TxExecutionResult.REVERTED : TxExecutionResult.SUCCESS,
  blockNumber: block,
  blockHash: `0xb${block}`,
})

/** The chain and the other stores, as the fake flow dependencies read them. */
export interface World {
  clock: { t: number }
  receipts: Map<string, ReturnType<typeof receipt>>
  finalizedAt: number
  rows: Map<string, FundingRow>
  balance: bigint
  sweep?: SweepSeen
  recovery?: `0x${string}`
  settled: boolean
  releaseSettled: boolean
  shape: SpendShape
  /** The most one transfer of the one-key balance moves. */
  cap: bigint
  /** The Faster offer the Fund step's quote makes; none without one. */
  faster?: FasterWithdrawal
  hashes: number
  route: "ok" | "route"
  verdict: PersistedRotationVerdict
}

const VERIFIED = { verdict: "verified" } as unknown as PersistedRotationVerdict

/** The burn timing and tip reads that make `offer`; without one, a zero tip that offers nothing. */
export function fasterQuote(offer?: FasterWithdrawal): FasterWithdrawalQuote {
  const eta = offer ?? { standardEtaSeconds: 1800, tippedEtaSeconds: 1800, worstSpeedupSeconds: 0 }
  return {
    estimate: {
      epoch: 1 as WithdrawalSpeedupEstimate["epoch"],
      checkpointIndex: 1,
      standardEtaSeconds: eta.standardEtaSeconds,
      standardAt: eta.standardEtaSeconds,
      tippedEtaSeconds: eta.tippedEtaSeconds,
      speedupSeconds: eta.worstSpeedupSeconds,
      worstSpeedupSeconds: eta.worstSpeedupSeconds,
      confidence: offer?.measured === false ? "fallback" : "measured",
      pastTipCutoff: false,
    },
    quote: { proverTip: offer?.proverTip ?? 0n, gasPriceWei: 1n, usdPerEth: 1n },
    // A latency tip at the rail's cap, which the rail takes.
    relay: offer?.relay ?? FAST_RELEASE.relay,
    latencyTip: offer?.latencyTip ?? 1n,
    maxLatencyTip: offer?.latencyTip ?? 1n,
  }
}

/**
 * Flow dependencies over an in-memory world: the sign, publish and fund steps record what they were
 * asked and move the world on; the re-root succeeds at once and the move sends over the fake node.
 */
export function makeFlowDeps(
  opts: { backend?: MemoryBackend; store?: SeededRotations; world?: Partial<World> } = {},
) {
  const world: World = {
    clock: { t: 2000 },
    receipts: new Map(),
    finalizedAt: 0,
    rows: new Map(),
    balance: 0n,
    settled: true,
    releaseSettled: true,
    shape: { notes: [3n * DAI], depositTotal: 0n, balance: 3n * DAI },
    cap: 2n * DAI,
    hashes: 0,
    route: "ok",
    verdict: VERIFIED,
    ...opts.world,
  }
  const backend = opts.backend ?? memoryBackend()
  const store = opts.store ?? testRotations(backend)
  const operations = createOperations({ db: openDatabase(backend), now: () => world.clock.t })
  const receiptOf = async (hash: string) => world.receipts.get(hash) ?? receipt(TxStatus.DROPPED)
  const tries = moveTries(operations, { getTxReceipt: receiptOf }, () => world.clock.t)
  const nextHash = () => word(0x100 + ++world.hashes)
  const { signature: _signature, ...prepared } = persistedRotation(storedRotation())
  const deps: BackupFlowDeps = {
    store,
    now: () => world.clock.t,
    mintAttemptId: () => `attempt-${world.hashes + 2}`,
    activeSince: 1000,
    session: "life-1",
    operations,
    verify: vi.fn(async () => world.verdict),
    fundability: vi.fn(async () => "fundable" as const),
    route: vi.fn(async () => world.route),
    l1: {
      settledBlock: vi.fn(async () => ({ number: 100, hash: word(0xf1) })),
      isSettled: vi.fn(async () => world.settled),
      txBlock: vi.fn(async () => ({ blockNumber: 70, blockHash: word(0x70) })),
      sipaBalance: vi.fn(async () => world.balance),
      sweep: vi.fn(async () => world.sweep),
      recovery: vi.fn(async () => world.recovery),
      releaseSettled: vi.fn(async () => world.releaseSettled),
    },
    node: {
      getTxReceipt: vi.fn(receiptOf),
      finalizedTimestampMs: vi.fn(async () => world.finalizedAt),
    },
    tracker: {
      row: vi.fn(async (localId: string) => world.rows.get(localId)),
      stamp: vi.fn(async (localId: string, txHash: string, _tx: object) => {
        const row = world.rows.get(localId)
        if (row) world.rows.set(localId, { ...row, phase: "submitting", l2TxHash: txHash })
      }),
    },
    prepare: vi.fn(async () => ({ prepared, plan: PLAN, fromBlock: 50 })),
    fundable: vi.fn(async () => {
      const { shape, cap } = world
      return (amount: bigint) =>
        fundingFits(amount, cap, shape, unreadDeposits(shape)).kind === "fits"
    }),
    strandedDeposit: vi.fn(async () => ({
      record: { sipaAddress: SIPA } as SipaDeposit,
      token: { address: SIPA, symbol: "DAI", decimals: 18 },
      balance: "1.4",
    })),
    sign: vi.fn(async () => "0x26" as const),
    publish: vi.fn(async () => undefined),
    republish: vi.fn(async () => undefined),
    // The node takes the funding only once the checkpoint ran, as the sdk's `onTxHash` contract says.
    fund: vi.fn(async (_r, _f, onTxHash) => {
      const hash = nextHash()
      await onTxHash(hash, { expiresAtMs: 5000 })
      world.receipts.set(hash, receipt(TxStatus.PENDING))
    }),
    reroot: vi.fn(async () => ({ switched: true, rebound: true })),
    move: {
      tokens: vi.fn(async () => ["tok"]),
      shape: vi.fn(async () => world.shape),
      deposits: vi.fn(async () => ({ kind: "exact" as const, amounts: [] })),
      cap: vi.fn(async () => world.cap),
      usesLeft: vi.fn(async () => true),
      links: vi.fn(async () => []),
      refundable: vi.fn(async () => "now" as const),
      refund: vi.fn(tries.asRefund(async () => undefined)),
      // The one-key balance leaves with each chunk, as one note.
      send: vi.fn(
        tries.asSend(async (_token, amount, onTxHash) => {
          const hash = nextHash()
          await onTxHash(hash, { expiresAtMs: 5000 })
          world.receipts.set(hash, receipt(TxStatus.PENDING))
          const left = world.shape.balance - amount
          world.shape = { notes: left > 0n ? [left] : [], depositTotal: 0n, balance: left }
        }),
      ),
      declined: vi.fn(isPasskeyCancelled),
    },
  }
  /** What the session's faster option quotes: the world's offer. */
  const quoteFaster = vi.fn(async () => fasterQuote(world.faster))
  return { deps, world, store, backend, quoteFaster, operations, ...tries }
}

/** The browser's passkey reads the backup screen takes, as the page's host composes them. */
export const BACKUP_PASSKEY: BackupScreenPasskey = {
  isCancelled: isPasskeyCancelled,
  written: passkeyWritten,
  providerName: providerNameFor,
}
