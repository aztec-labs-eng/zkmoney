import { getAddress, keccak256, type Address, type Hash, type Hex } from "viem"
import type { SIPADepositPhase } from "@obsidion/core/types"
import { isIntentDeployArgs, type SipaSweepDeployArgs } from "@obsidion/sdk"
import type { Database, Reads, Write } from "../store/database"
import { WalletError, type Failure } from "../errors"
import {
  decodeRecord,
  loadRecords,
  persistentStore,
  type RecordSet,
} from "../store/persistentStore"
import {
  SIPA_DEPOSIT_RECORD_VERSION,
  sipaDepositId,
  sipaDepositTransition,
  type SipaDepositEvent,
  type SipaDepositFields,
} from "./sipaDepositTransition"
import type { ReadonlyStore } from "../store/store"
import {
  decodeSipaDeposits,
  KEY_SIPA_DEPOSITS,
  sipaInBaseUnits,
  migrateSipaDeposits,
} from "../../storageMigrations/sipaDeposits"

export type { SIPADepositPhase }
export * from "./sipaDepositTransition"

type AccountRecovery = {
  recoveryAccount: Address
  recoveryCommitment: Hex
  accountFactory: Address
  forwardingTable: Address
}

export type SipaOrigin = {
  sipaFactory: Address
  implementation: Address
  intentHash: Hex
  resweepable: boolean
} & (
  | { protocol: "legacy-eoa"; rollupVersion: string; recoveryAddress: Address }
  | ({ protocol: "account"; rollupVersion: string } & AccountRecovery)
  | ({ protocol: "factory" } & AccountRecovery)
)

export function originDeployArgs(origin: SipaOrigin): SipaSweepDeployArgs {
  const common = {
    implementation: origin.implementation,
    intentHash: origin.intentHash,
    resweepable: origin.resweepable,
  }
  switch (origin.protocol) {
    case "legacy-eoa":
      return {
        ...common,
        rollupVersion: BigInt(origin.rollupVersion),
        recoveryAddress: origin.recoveryAddress,
      }
    case "account":
      return {
        ...common,
        rollupVersion: BigInt(origin.rollupVersion),
        recoveryCommitment: origin.recoveryCommitment,
        forwardingTable: origin.forwardingTable,
      }
    case "factory":
      return { ...common, recoveryCommitment: origin.recoveryCommitment }
  }
}

export function sipaOriginOf(
  sipaFactory: Address,
  args: SipaSweepDeployArgs,
  recovery: Omit<AccountRecovery, "recoveryCommitment" | "forwardingTable"> & {
    forwardingTable?: Address
  },
): SipaOrigin {
  const common = {
    sipaFactory,
    implementation: args.implementation,
    intentHash: args.intentHash,
    resweepable: args.resweepable,
  }
  if ("recoveryAddress" in args) {
    return {
      ...common,
      protocol: "legacy-eoa",
      rollupVersion: args.rollupVersion.toString(),
      recoveryAddress: args.recoveryAddress,
    }
  }
  const forwardingTable = isIntentDeployArgs(args) ? args.forwardingTable : recovery.forwardingTable
  if (!forwardingTable) throw new WalletError("invariant", "a SIPA origin with no forwarding table")
  const account = {
    ...common,
    recoveryAccount: recovery.recoveryAccount,
    accountFactory: recovery.accountFactory,
    recoveryCommitment: args.recoveryCommitment,
    forwardingTable,
  }
  return "rollupVersion" in args
    ? { ...account, protocol: "account", rollupVersion: args.rollupVersion.toString() }
    : { ...account, protocol: "factory" }
}

export interface SIPASweep {
  inboxIndex: string
  sweepTxHash: Hash
  settledAt?: number
  portal?: Address
  l2Token?: string
  tokenAddress?: Address
  tokenSymbol?: string
  tokenDecimals?: number
  fee?: string
  netAmount: string
  messageKey?: Hex
  grossAmount?: string
  fundingTokenSymbol?: string
  fundingTokenDecimals?: number
}

export interface SIPAPendingSweep {
  inboxIndex: string
  amount: string
  messageKey: Hex
  blockNumber: string
  sweepTxHash: Hash
  portal?: Address
  grossAmount?: string
  fundingToken?: Address
  sweptAt?: number
  fee?: string
  settledAt?: number
  spent?: true
}

export interface SipaDeposit {
  sipaAddress: Address
  version?: number
  recipientL2Address: string
  messageSecret: string
  recipientHash: string
  recoveryAddress: string
  origin?: SipaOrigin
  l1ChainId: number
  networkId?: string
  amountAtomic: string
  tokenSymbol: string
  phase: SIPADepositPhase
  startTime: number
  replayed?: boolean
  endTime?: number
  resolvedName?: string
  intent?: "registration" | "add-passkey"
  direct?: { recipientCommitment: Hex; executor?: Address; expected?: string; portal?: Address }
  tokenAddress?: Address
  rowToken?: Address
  tokenDecimals?: number
  inboxIndex?: string
  claimedInboxIndexes?: string[]
  sweeps?: SIPASweep[]
  netAmount?: string
  fee?: string
  registrationFee?: string
  sweepTxHash?: Hash
  recoveryTxHash?: Hash
  failure?: Failure
  observedFrom?: string
  rescanFrom?: string
  claimLanded?: { inboxIndex: string; at: number }
  pendingSweeps?: SIPAPendingSweep[]
  republishAskedAt?: number
  heldBalance?: string
  heldBalances?: Record<string, string>
  fundingTxHash?: Hash
  fundingFromAddress?: Address
  fundingTokenSymbol?: string
  funding?: "plain" | "bridge"
  fundingLookupUntil?: number
  walletName?: string
  walletAddress?: string
  slot?: SipaSlot
  broadcast?: SipaBroadcast
}

export const depositSettlesIn = (
  record: Pick<SipaDeposit, "rowToken" | "tokenAddress">,
): string | undefined => (record.rowToken ?? record.tokenAddress)?.toLowerCase()

export type BroadcastKind = "registration" | "deposit" | "pool"

export type BroadcastSource =
  | { type: "registration"; account: string }
  | { type: "slot" }
  | { type: "rotation"; owner: string }

export interface SipaSlot {
  day: number
  nonce: number
  deployment?: string
}

export type BroadcastState = "queued" | "proving" | "sent" | "landed"

export type SipaBroadcastWait = "unlock" | "registration" | "balanceMove"

export interface SipaBroadcast {
  kind: BroadcastKind
  source: BroadcastSource
  state: BroadcastState
  createdAt: number
  shownAt?: number
  fundedAt?: number
  failures: number
  retryAt?: number
  operationId?: string
  republishSince?: number
  failure?: Failure
  wait?: SipaBroadcastWait
  tokens?: Address[]
}

export type BroadcastJob = SipaBroadcast & { address: string }

export type OwedBroadcast = Pick<SipaBroadcast, "kind" | "source"> &
  Partial<Pick<SipaBroadcast, "shownAt" | "fundedAt" | "operationId" | "republishSince">>

export interface SipaSweepRow {
  portal: Address
  l2Token: string
  token: { address: Address; symbol: string; decimals: number }
}

export function selectSipaDeposit(
  { records }: Pick<RecordSet<SipaDeposit>, "records">,
  address: string,
): SipaDeposit | undefined {
  const id = address.toLowerCase()
  return records.find((r) => r.sipaAddress.toLowerCase() === id)
}

export function sipaSweepsReceived(record: SipaDeposit | null | undefined): boolean {
  return (
    record?.phase === "claimed" &&
    !!record.claimedInboxIndexes?.length &&
    !record.pendingSweeps?.length
  )
}

export function directDepositKey(recipientCommitment: Hex): Address {
  return getAddress(`0x${keccak256(recipientCommitment.toLowerCase() as Hex).slice(-40)}`)
}

export function claimedSweepsTotal(record: SipaDeposit | null | undefined): bigint {
  const claimed = new Set(record?.claimedInboxIndexes ?? [])
  return (record?.sweeps ?? [])
    .filter((sweep) => claimed.has(sweep.inboxIndex))
    .reduce((sum, sweep) => sum + BigInt(sweep.netAmount), 0n)
}

export function directDepositSettled(record: SipaDeposit | null | undefined): boolean {
  const expected = record?.direct?.expected
  return (
    expected !== undefined &&
    sipaSweepsReceived(record) &&
    claimedSweepsTotal(record) >= BigInt(expected)
  )
}

export function isAccountMoveSipa(record: Pick<SipaDeposit, "intent">): boolean {
  return record.intent === "add-passkey"
}

const PREFIX = "acct/sipaDeposits"

export const sipaCursorKey = (portal: string, recipient: string) =>
  `acct/sipaCursor/${portal.toLowerCase()}/${recipient.toLowerCase()}`

export const sipaSetsKey = (recipient: string) => `acct/sipaSets/${recipient.toLowerCase()}`

export function storedSipaDeposits(db: {
  get(key: string): string | null | undefined
  keys(prefix: string): string[]
}): SipaDeposit[] {
  const out = new Map<string, SipaDeposit>()
  for (const k of db.keys(`${PREFIX}/`)) {
    const raw = db.get(k)
    if (raw === null || raw === undefined) continue
    const record = decodeRecord(raw) as SipaDeposit
    if (typeof record?.sipaAddress === "string")
      out.set(sipaDepositId(record.sipaAddress), sipaInBaseUnits(record))
  }
  for (const [id, record] of decodeSipaDeposits(db.get(KEY_SIPA_DEPOSITS) ?? undefined)) {
    if (!out.has(id)) out.set(id, record)
  }
  return [...out.values()]
}

export interface SipaDepositsDeps {
  db: Database
  legacy?: {
    db: Pick<Reads, "get">
    scope: string | null
    slots?: Pick<Database, "range">
  }
  account: boolean
  funded?(): void
  now: () => number
}

const showsFunds = (r: SipaDeposit | undefined) =>
  /[1-9]/.test(r?.heldBalance ?? "") || (r?.sweeps?.length ?? 0) > 0

export interface SipaDeposits {
  readonly view: ReadonlyStore<RecordSet<SipaDeposit>>
  readonly ready: Promise<void>
  get(address: string, w?: Write): Promise<SipaDeposit | undefined>
  byRecipient(recipient: string): Promise<readonly SipaDeposit[]>
  apply(address: string, event: SipaDepositEvent, w?: Write): Promise<SipaDeposit | undefined>
  applyAll(
    events: readonly (readonly [string, SipaDepositEvent])[],
    w?: Write,
  ): Promise<SipaDeposit[]>
  adopt(record: SipaDepositFields): Promise<boolean>
  stampSweepRows(networkId: string, pinned: SipaSweepRow): Promise<SipaDeposit[]>
  oweBroadcast(address: string, owed: OwedBroadcast): Promise<SipaDeposit | undefined>
  handOut(candidates: readonly string[], at: number): Promise<SipaDeposit | undefined>
}

export function createSipaDeposits(deps: SipaDepositsDeps): SipaDeposits {
  const { db } = deps
  const store = persistentStore<SipaDeposit, "recipient">(db, {
    prefix: PREFIX,
    version: 6,
    id: (record) => sipaDepositId(record.sipaAddress),
    migrate: (from, w) =>
      migrateSipaDeposits(from, w, { db, prefix: PREFIX, legacy: deps.legacy, now: deps.now }),
    indexes: {
      recipient: (record) =>
        record.recipientL2Address ? [record.recipientL2Address.toLowerCase()] : [],
    },
    load: "all",
  })
  const firstFunds = new Set<string>()
  const { funded } = deps
  if (funded)
    db.onCommit((ops) => {
      for (const [key, raw] of ops) {
        if (!firstFunds.delete(key) || raw === null) continue
        if (showsFunds(decodeRecord(raw) as SipaDeposit)) funded()
      }
    })
  const writing = async <T>(w: Write | undefined, fn: (w: Write) => Promise<T>): Promise<T> => {
    if (w) return fn(w)
    await store.ready
    return db.write(fn)
  }
  const applyAll: SipaDeposits["applyAll"] = (events, w) =>
    writing(w, async (w) => {
      const changed: SipaDeposit[] = []
      const now = deps.now()
      for (const [address, event] of events) {
        if (!deps.account && event.type === "seeded")
          throw new WalletError(
            "wallet.notReady",
            "sipaDeposits: no account to file a registration seed under",
          )
        const id = sipaDepositId(address)
        const record = await store.get(id, w)
        const next = sipaDepositTransition(record, event, now)
        if (next === null) await store.remove(id, w)
        if (!next) continue
        if (next.intent === "registration" && !showsFunds(record) && showsFunds(next))
          firstFunds.add(`${PREFIX}/${id}`)
        await store.put(next, w)
        changed.push(next)
      }
      return changed
    })

  return {
    view: store.view,
    ready: store.ready,
    get: (address, w) => store.get(sipaDepositId(address), w),
    byRecipient: (recipient) => loadRecords(store.where("recipient", recipient.toLowerCase())),
    applyAll,
    async apply(address, event, w) {
      const [next] = await applyAll([[address, event]], w)
      return next
    },
    adopt: (record) =>
      writing(undefined, async (w) => {
        if (await store.get(sipaDepositId(record.sipaAddress), w)) return false
        await applyAll([[record.sipaAddress, { type: "imported", fields: record }]], w)
        return true
      }),
    async oweBroadcast(address, owed) {
      const [next] = await applyAll([
        [address, { type: "broadcastOwed", address, owed, at: deps.now() }],
      ])
      return next
    },
    handOut: (candidates, at) =>
      writing(undefined, async (w) => {
        for (const address of candidates) {
          if ((await store.get(sipaDepositId(address), w))?.broadcast?.kind !== "pool") continue
          const [shown] = await applyAll([[address, { type: "shown", at }]], w)
          return shown
        }
        return undefined
      }),
    async stampSweepRows(networkId, pinned) {
      const due = (await loadRecords(store.view)).filter(
        (r) => (r.version ?? 1) < SIPA_DEPOSIT_RECORD_VERSION,
      )
      if (due.length === 0) return []
      return applyAll(
        due.map((r) => [r.sipaAddress, { type: "sweepRowsStamped", networkId, pinned }] as const),
      )
    },
  }
}
