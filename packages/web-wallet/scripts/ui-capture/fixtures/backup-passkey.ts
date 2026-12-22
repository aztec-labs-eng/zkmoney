import {
  fundingLocalId,
  WalletError,
  type AllowanceSnapshot,
  type BackupAddRelease,
  type BackupRotationRecord,
  type BackupRotationStored,
  type MoveSend,
  type OperationRecord,
  type ResumeAnswer,
} from "@obsidion/front-core"
import {
  backupAddOptionsFor,
  backupRefused,
  markPasskeyWritten,
  type BackupAddOptions,
  type UserAgentInfo,
} from "@obsidion/passkey-web"
import { APPLE_ICLOUD_AAGUID } from "@obsidion/core/constants"
import { EcdsaK256AlphaAuthProvider, pubkeyHexOf, RotationRouteNotLiveError } from "@obsidion/sdk"
import type { EntryFacts } from "@obsidion/wallet-features/flows/backupPasskey/backupPasskeyFacts"
import type { Address, Hex } from "viem"
import { DEMO_SIGNING_KEY_HEX } from "../../../src/dev/demoFixtures"
import { captureDemo } from "./control"
import { CAPTURE_OFFER } from "./faster-offer"
import type {
  BackupScreenId,
  BackupScreenInput,
  EntryInput,
} from "@obsidion/wallet-features/flows/backupPasskey/backupScreen"

const DAI = 10n ** 18n
const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address

export const BACKUP_OWNER = addr(0x0b0e)
const SIPA = addr(0x51)
const TWO_KEY = word(0x2b)
const BACKUP_PUBKEY = "b2".repeat(64)
const OTHER_PUBKEY = "a1".repeat(64)

let sessionPubkey: Promise<string> | undefined
export const sessionPubkeyHex = () =>
  (sessionPubkey ??= pubkeyHexOf(
    new EcdsaK256AlphaAuthProvider(Buffer.from(DEMO_SIGNING_KEY_HEX, "hex")),
  ))

export interface FixtureKey {
  role: "sign-up" | "backup"
  session: boolean
  name?: string
  aaguid?: string
  securityKey?: true
}

export type FixtureKeys = "loading" | "unreadable" | "unverified" | readonly FixtureKey[]

interface BackupFixture {
  screen: BackupScreenId
  keys: FixtureKeys
  input: Partial<BackupScreenInput>
  oneDevice?: true
}

const SIGN_UP: FixtureKey = { role: "sign-up", session: true, name: "This Mac" }
const SIGN_UP_ICLOUD: FixtureKey = { role: "sign-up", session: true, aaguid: APPLE_ICLOUD_AAGUID }
const SIGN_UP_SECURITY_KEY: FixtureKey = { role: "sign-up", session: true, securityKey: true }
const BOTH: readonly FixtureKey[] = [SIGN_UP, { role: "backup", session: false, name: "iPhone" }]
const ELSEWHERE: readonly FixtureKey[] = [{ ...SIGN_UP, session: false }]

export const keyPubkey = (key: FixtureKey, session: string) =>
  key.session ? session : key.role === "backup" ? BACKUP_PUBKEY : OTHER_PUBKEY

const ALLOWANCE: AllowanceSnapshot = {
  status: "ready",
  read: {
    fpcAddress: "0x1",
    railId: 0,
    payer: "0x2",
    allowance: { subscribed: true, uses: 10, maxTx: 10, refillPeriod: 0 },
  },
  state: { kind: "available", available: 10, renews: false },
  refreshing: false,
}
const CREDITED = 1n
const FUNDING = (5547n * DAI) / 10000n + CREDITED
const FACTS: EntryFacts = {
  routeLive: true,
  balance: 120n * DAI,
  fundingAmount: FUNDING,
  credited: CREDITED,
  chunk: { kind: "fits" },
  fits: () => true,
  plan: true,
  moves: 2,
  savingsMoving: false,
  withdrawalInFlight: false,
  links: 0,
  historicBalance: false,
  upgradeUnfinished: false,
  quote: {
    total: FUNDING - CREDITED,
    fixed: (35n * DAI) / 100n,
    network: FUNDING - CREDITED - (35n * DAI) / 100n,
  },
}
const RELEASE: BackupAddRelease = {
  landingSeconds: 60,
  standardEtaSeconds: 20 * 60,
  tippedEtaSeconds: 3 * 60,
  l1SlotSeconds: 12,
}
const DEVICE: UserAgentInfo = {
  osFamily: "macos",
  osVersionReported: "15",
  browserFamily: "chrome",
  browserVersionReported: "140",
}
const PLACE: BackupAddOptions = backupAddOptionsFor({
  reach: "ok",
  extension: "none",
  protonKept: false,
  ignoresHints: false,
  os: "macos",
  signUpManager: "Apple Passwords",
})
const PLACE_EXTENSION: BackupAddOptions = backupAddOptionsFor({
  reach: "ok",
  extension: "bitwarden",
  protonKept: false,
  ignoresHints: false,
  os: "macos",
  signUpManager: "Apple Passwords",
})
const entry = (over: Partial<EntryInput> = {}): EntryInput => ({
  allowance: ALLOWANCE,
  facts: FACTS,
  railFailed: false,
  registering: false,
  device: DEVICE,
  place: PLACE,
  ...over,
})
const WITHDRAWING = entry({ facts: { ...FACTS, withdrawalInFlight: true } })
const SHORT = entry({ facts: { ...FACTS, balance: (3n * DAI) / 10n } })
const SHORT_WITHDRAWING = entry({
  facts: { ...FACTS, balance: (3n * DAI) / 10n, withdrawalInFlight: true },
})
const fitsUntipped = (amount: bigint) => amount <= FUNDING
const TIP_SHORT = entry({ facts: { ...FACTS, fits: fitsUntipped } })
const NO_ROUTE = entry({ facts: { ...FACTS, routeLive: false } })
const start = (over: Partial<BackupScreenInput> = {}): Partial<BackupScreenInput> => ({
  saved: null,
  laptop: true,
  entry: entry(),
  ...over,
})

const ATTEMPT = "capture-attempt"
const PLAN = {
  address: TWO_KEY,
  fundingAmount: FUNDING.toString(),
  deposited: ((3496n * DAI) / 10000n + CREDITED).toString(),
  credited: CREDITED.toString(),
  approvals: 1,
  moves: 2,
}
const ROTATION: BackupRotationStored = {
  owner: BACKUP_OWNER,
  intent: {
    rollupVersion: "6",
    recipientCommitment: word(5),
    owner: BACKUP_OWNER,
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
}
const STARTED = Date.parse("2026-09-01T11:48:00.000Z")
export const CAPTURE_NOW = STARTED + 19 * 60_000

const created = (over: Partial<BackupRotationRecord> = {}): BackupRotationRecord => ({
  owner: BACKUP_OWNER,
  attemptId: ATTEMPT,
  phase: "created",
  backup: {
    credentialId: "capture-backup",
    pubkeyHex: BACKUP_PUBKEY,
    envelopeHex: "01".repeat(62),
    userHandle: "Y2FwdHVyZQ",
    prfSlot: "first",
    securityKey: false,
  },
  fundings: [],
  createdAt: STARTED,
  updatedAt: STARTED,
  ...over,
})
const signed = (over: Partial<BackupRotationRecord> = {}) =>
  created({ phase: "signed", plan: PLAN, rotation: ROTATION, fromBlock: 50, ...over })
const funding = (
  outcome?: BackupRotationRecord["fundings"][number]["outcome"],
): Pick<BackupRotationRecord, "fundings"> => ({
  fundings: [
    {
      attemptId: ATTEMPT,
      localId: fundingLocalId(ATTEMPT),
      operationId: `withdraw-${ATTEMPT}`,
      session: "capture",
      expiresAtMs: STARTED + 60 * 60_000,
      ...(outcome && { outcome }),
    },
  ],
})
const LANDED: Pick<BackupScreenInput, "funding" | "release"> = {
  funding: {
    phase: "awaiting_proven",
    startTime: STARTED + 4 * 60_000,
    minedAt: STARTED + 5 * 60_000,
  },
  release: RELEASE,
}
const moving = (over: Partial<BackupRotationRecord> = {}) =>
  signed({ phase: "moved", ...funding("swept"), ...over })
const MAIN = word(0x7a)
const SAVINGS = word(0x7b)
const VAULT = word(0x7c)
const TOKENS = { main: MAIN, savings: [SAVINGS, VAULT] }
type Run = NonNullable<BackupRotationRecord["move"]>["runs"][number]
type Chunk = Run["chunks"][number]
const tried = (operationId: string, state: "planned" | "claimed" | "submitted" | "mined") => ({
  ...(state !== "planned" && { operationId }),
  ...((state === "submitted" || state === "mined") && { expiresAtMs: STARTED + 60 * 60_000 }),
  ...(state === "mined" && { checkpointed: true as const }),
})
const chunk = (token: string, state: "planned" | "claimed" | "submitted" | "mined"): Chunk => ({
  token,
  amount: (60n * DAI).toString(),
  ...tried(`capture-send-${token}`, state),
})
const TAKEN: Pick<BackupRotationRecord, "refunds"> = {
  refunds: { links: [{ link: "capture-link", ...tried("capture-refund", "mined") }] },
}
const operationsOf = (record: BackupRotationRecord): BackupScreenInput["operations"] => {
  const pays = record.fundings.map(
    (f): OperationRecord => ({
      operationId: f.operationId,
      flow: "withdraw",
      summary: "",
      state: f.outcome ? "settled" : "sent",
      startedAt: STARTED + 4 * 60_000,
      txHash: word(0x101),
      ...(f.outcome && { endedAt: STARTED + 5 * 60_000 }),
    }),
  )
  const sends: MoveSend[] = [
    ...(record.refunds?.links ?? []),
    ...(record.move?.runs ?? []).flatMap((r) => r.chunks),
  ]
  const records = sends.flatMap((send, i): OperationRecord[] => {
    if (!send.operationId) return []
    const state = send.checkpointed ? "settled" : send.expiresAtMs ? "sent" : "local"
    return [
      {
        operationId: send.operationId,
        flow: "backup-move",
        summary: "",
        state,
        startedAt: STARTED,
        ...(state !== "local" && { txHash: word(0x200 + i) }),
      },
    ]
  })
  return { records: [...pays, ...records], loaded: true, failed: false }
}
const run = (chunks: Chunk[], resume: ResumeAnswer, over: Partial<Run> = {}) =>
  saved(
    moving({
      phase: "rerooted",
      ...TAKEN,
      move: { runs: [{ plannedAt: 1, m: chunks.length, depositBound: false, chunks, ...over }] },
    }),
    resume,
    { tokens: TOKENS },
  )
const PREAUTH: NonNullable<BackupRotationRecord["preauth"]> = {
  funding: "attempt-1",
  batches: [{ intents: [word(0x31), word(0x32), word(0x33), word(0x34)], witness: "0x5a" }],
  sends: [
    { link: "capture-link", nonce: word(0x40), batch: 0 },
    { token: MAIN, amount: (60n * DAI).toString(), nonce: word(0x41), batch: 0 },
    { token: SAVINGS, amount: (60n * DAI).toString(), nonce: word(0x42), batch: 0 },
  ],
}
const automatic = (chunks: Chunk[]) =>
  saved(
    moving({
      phase: "rerooted",
      refunds: { links: [{ ...TAKEN.refunds!.links[0]!, preauth: 0 }] },
      preauth: PREAUTH,
      move: {
        runs: [
          {
            plannedAt: 1,
            m: chunks.length,
            depositBound: false,
            chunks: chunks.map((c, i) => ({ ...c, preauth: i + 1 })),
          },
        ],
      },
    }),
    { wait: "chunk" },
    { tokens: TOKENS },
  )
const parked = (
  attention: BackupRotationRecord["attention"],
  over: Partial<BackupRotationRecord> = {},
) => signed({ phase: "attention", ...(attention && { attention }), suspended: "funded", ...over })
const GONE: BackupRotationRecord["sweep"] = {
  index: "3",
  blockNumber: 90,
  blockHash: word(0x90),
  credited: ((14n * DAI) / 10n).toString(),
  recheck: "gone",
}

const saved = (
  record: BackupRotationRecord,
  resume: ResumeAnswer | null = {},
  over: Partial<BackupScreenInput> = {},
): Partial<BackupScreenInput> => ({
  saved: record,
  operations: operationsOf(record),
  deps: "ready",
  drive: { record, ...(resume && { resume }), approving: false },
  ...over,
})
const approveFailed = (error: unknown) =>
  saved(created(), null, { failure: { step: "approve", error, attemptId: ATTEMPT } })
const closed = () => new DOMException("The passkey request was closed", "NotAllowedError")

export const BACKUP_FIXTURES = {
  "loading": { screen: "loading", keys: "loading", input: {} },
  "loading-rotation": {
    screen: "loading",
    keys: [SIGN_UP],
    input: { saved: signed(), deps: "building" },
  },
  "keys": {
    screen: "keys",
    keys: [SIGN_UP_ICLOUD],
    input: start({ release: RELEASE, offer: CAPTURE_OFFER }),
  },
  "keys-one-device": {
    screen: "keys",
    keys: [SIGN_UP_SECURITY_KEY],
    input: start({ release: RELEASE, offer: CAPTURE_OFFER }),
    oneDevice: true,
  },
  "keys-two": {
    screen: "keys",
    keys: [SIGN_UP_ICLOUD, { role: "backup", session: false }],
    input: { saved: null },
  },
  "keys-unregistered": { screen: "keys", keys: "unverified", input: start() },
  "keys-adding": { screen: "keys", keys: [SIGN_UP], input: start({ start: "intro" }) },
  "intro": {
    screen: "intro",
    keys: [SIGN_UP],
    input: start({ start: "intro", release: RELEASE, offer: CAPTURE_OFFER }),
  },
  "intro-tip-short": {
    screen: "intro",
    keys: [SIGN_UP],
    input: start({ start: "intro", release: RELEASE, offer: CAPTURE_OFFER, entry: TIP_SHORT }),
  },
  "intro-links": {
    screen: "intro",
    keys: [SIGN_UP],
    input: start({
      start: "intro",
      release: RELEASE,
      offer: CAPTURE_OFFER,
      entry: entry({ facts: { ...FACTS, links: 1 } }),
    }),
  },
  "place": { screen: "place", keys: [SIGN_UP], input: start({ start: "place" }) },
  "place-key": {
    screen: "place",
    keys: [SIGN_UP],
    input: start({ start: "place", picked: "key", entry: entry({ place: PLACE_EXTENSION }) }),
  },
  "blocked": {
    screen: "blocked",
    keys: [SIGN_UP],
    input: start({ start: "intro", entry: WITHDRAWING }),
  },
  "blocked-balance": {
    screen: "blocked",
    keys: [SIGN_UP],
    input: start({ start: "intro", entry: SHORT_WITHDRAWING }),
  },
  "low-balance": {
    screen: "lowBalance",
    keys: [SIGN_UP],
    input: start({ start: "intro", entry: SHORT }),
  },
  "unavailable": {
    screen: "unavailable",
    keys: [SIGN_UP],
    input: start({ start: "intro", entry: NO_ROUTE }),
  },
  "unavailable-raised": {
    screen: "unavailable",
    keys: [SIGN_UP],
    input: approveFailed(new RotationRouteNotLiveError("capture")),
  },
  "unreadable-keys": { screen: "unreadable", keys: "unreadable", input: { saved: null } },
  "unreadable-entry": {
    screen: "unreadable",
    keys: [SIGN_UP],
    input: start({ start: "intro", entry: entry({ facts: "unreadable" }) }),
  },
  "unreadable-deps": {
    screen: "unreadable",
    keys: [SIGN_UP],
    input: { saved: signed(), deps: "failed" },
  },
  "first-passkey": { screen: "firstPasskey", keys: ELSEWHERE, input: start({ start: "intro" }) },
  "first-passkey-raised": {
    screen: "firstPasskey",
    keys: ELSEWHERE,
    input: approveFailed(new WalletError("account.firstPasskeyRequired")),
  },
  "approve": { screen: "approve", keys: [SIGN_UP], input: saved(created(), null) },
  "approve-key": {
    screen: "approve",
    keys: [SIGN_UP_ICLOUD],
    input: saved(
      created({
        backup: { ...created().backup, securityKey: true },
        createdAt: CAPTURE_NOW - 30_000,
      }),
      null,
    ),
  },
  "approve-publish": { screen: "approve", keys: [SIGN_UP], input: saved(signed()) },
  "approve-pay": {
    screen: "approve",
    keys: [SIGN_UP],
    input: saved(signed({ phase: "published" }), { wait: "funding" }, { release: RELEASE }),
  },
  "approve-pay-tip-short": {
    screen: "approve",
    keys: [SIGN_UP],
    input: saved(
      signed({ phase: "published" }),
      { wait: "funding" },
      { release: RELEASE, fit: { fits: fitsUntipped, done: true } },
    ),
  },
  "approve-declined": {
    screen: "approve",
    keys: [SIGN_UP],
    input: approveFailed(closed()),
  },
  "adding": {
    screen: "adding",
    keys: [SIGN_UP],
    input: saved(signed({ phase: "funded", ...funding() }), {}, LANDED),
  },
  "adding-automatic": {
    screen: "adding",
    keys: [SIGN_UP],
    input: saved(signed({ phase: "funded", ...funding(), preauth: PREAUTH }), {}, LANDED),
  },
  "adding-delayed": {
    screen: "adding",
    keys: [SIGN_UP],
    input: saved(parked("route", funding())),
  },
  "adding-relanding": {
    screen: "adding",
    keys: [SIGN_UP],
    input: saved(signed({ phase: "swept", ...funding("swept"), sweep: GONE }), { watch: true }),
  },
  "finish": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(moving(), { wait: "approval" }),
  },
  "finish-automatic": {
    screen: "finish",
    keys: [SIGN_UP],
    input: automatic([chunk(MAIN, "submitted"), chunk(SAVINGS, "planned")]),
  },
  "finish-declined": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(
      moving({
        move: { runs: [{ plannedAt: 1, m: 1, depositBound: false, declined: true, chunks: [] }] },
      }),
      { wait: "declined" },
    ),
  },
  "finish-uses": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(moving(), { wait: "uses" }),
  },
  "finish-paused": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(parked("move", { suspended: "moved", ...funding("swept") })),
  },
  "finish-relanding": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(moving({ sweep: GONE }), { watch: true }),
  },
  "finish-relanding-approve": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(moving({ sweep: GONE }), { wait: "approval", watch: true }),
  },
  "finish-links": {
    screen: "finish",
    keys: [SIGN_UP],
    input: saved(
      moving({
        phase: "rerooted",
        refunds: { links: [{ link: "capture-link" }] },
      }),
      { wait: "approval" },
      { tokens: TOKENS },
    ),
  },
  "finish-main-confirming": {
    screen: "finish",
    keys: [SIGN_UP],
    input: run([chunk(MAIN, "submitted"), chunk(SAVINGS, "planned")], { wait: "chunk" }),
  },
  "finish-savings-asking": {
    screen: "finish",
    keys: [SIGN_UP],
    input: run([chunk(MAIN, "mined"), chunk(SAVINGS, "planned")], { wait: "approval" }),
  },
  "finish-vaults": {
    screen: "finish",
    keys: [SIGN_UP],
    input: run([chunk(MAIN, "mined"), chunk(SAVINGS, "mined"), chunk(VAULT, "planned")], {
      wait: "approval",
    }),
  },
  "finish-upper-bound": {
    screen: "finish",
    keys: [SIGN_UP],
    input: run(
      [chunk(MAIN, "planned"), chunk(MAIN, "planned"), chunk(SAVINGS, "planned")],
      { wait: "approval" },
      { depositBound: true },
    ),
  },
  "finish-rows-declined": {
    screen: "finish",
    keys: [SIGN_UP],
    input: run(
      [chunk(MAIN, "mined"), chunk(SAVINGS, "planned")],
      { wait: "declined" },
      { declined: true },
    ),
  },
  "done": {
    screen: "done",
    keys: [SIGN_UP_ICLOUD, { role: "backup", session: false, securityKey: true }],
    input: saved(signed({ phase: "done", ...funding("swept") })),
  },
  "done-relanding": {
    screen: "done",
    keys: BOTH,
    input: saved(signed({ phase: "done", sweep: GONE }), { watch: true }),
  },
  "failed-closed": {
    screen: "failed",
    keys: [SIGN_UP],
    input: start({ failure: { step: "add", error: closed() } }),
  },
  "failed-refused": {
    screen: "failed",
    keys: [SIGN_UP],
    input: start({
      picked: "key",
      failure: {
        step: "add",
        error: backupRefused("key-no-prf", { userAgent: DEVICE }),
      },
    }),
  },
  "failed-same-manager": {
    screen: "failed",
    keys: [SIGN_UP],
    input: start({
      picked: "computer",
      failure: {
        step: "add",
        error: markPasskeyWritten(
          backupRefused("same-manager", { providerName: "Apple Passwords" }),
        ),
      },
    }),
  },
  "failed-changed": {
    screen: "failed",
    keys: [SIGN_UP],
    input: saved(signed({ phase: "conflict" })),
  },
  "failed-unknown": {
    screen: "failed",
    keys: [SIGN_UP],
    input: approveFailed(new Error("capture failure")),
  },
  "failed-route": {
    screen: "failed",
    keys: [SIGN_UP],
    input: saved(parked("route", { suspended: "signed" })),
  },
  "recovery": {
    screen: "recovery",
    keys: [SIGN_UP],
    input: saved(parked("stranded", funding("mined"))),
  },
  "recovery-sent": {
    screen: "recovery",
    keys: [SIGN_UP],
    input: saved(parked("stranded", { ...funding("mined"), recovery: { txHash: word(0xab) } })),
  },
  "recovery-recovered": {
    screen: "recovery",
    keys: [SIGN_UP],
    input: saved(signed({ phase: "recovered", recovery: { txHash: word(0xab) } })),
  },
} as const satisfies Record<string, BackupFixture>

export function backupFixture(): BackupFixture | null {
  if (!captureDemo.active()) return null
  const name = new URLSearchParams(location.search).get("backupFixture")
  if (name === null) return null
  if (!Object.hasOwn(BACKUP_FIXTURES, name))
    throw new WalletError("invariant", `Unknown backup fixture: ${name}`)
  return BACKUP_FIXTURES[name as keyof typeof BACKUP_FIXTURES]
}
