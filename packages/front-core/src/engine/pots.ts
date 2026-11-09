import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  PotService,
  potRefund,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type Pot,
  type PotMember,
  type PotProposalState,
  type PotState,
  type RegisteredTeeSigner,
  type TokenService,
} from "@obsidion/sdk"
import type { Database } from "./database"
import { WalletError } from "./errors"
import type { DomainRecord } from "./operationTransition"
import type { RecordSet } from "./persistentStore"
import type { Query, QueryFactory } from "./query"
import { service, type Service } from "./service"
import type { ReadonlyStore } from "./store"
import { strictRecords } from "./strictRecords"

/** How often a pot on screen is read again: members join and approve from other devices. */
const POT_POLL_MS = 15_000

/**
 * A pot this account made or was invited to. Its secret gives the pot's keys and address, so the
 * record is the account's only way back to the pot's funds; everything else is read from chain.
 */
export type PotRecord = DomainRecord<{
  /** The pot's address, lowercase. */
  address: string
  /** The pot's secret, hex. */
  secret: string
  /** The class the address derives from, hex. */
  classId: string
  /** The L1 chain and rollup the pot lives on. */
  chainId: number
  rollupVersion: number
  /** What its creator called it. The chain does not hold it. */
  name: string
  /** The invite this account joins with, hex. */
  invite: string
  /** The creator's invites for the others, hex, in invite order. */
  invites?: string[]
  addedAt: number
  /** Removed from this device's list. */
  hiddenAt?: number
}>

export type PotEvent =
  /** Made here, or opened from an invite link. */
  { type: "added"; record: PotRecord } | { type: "hidden"; at: number }

/**
 * The one place a pot record changes; `undefined` leaves it as it is. A pot added again keeps its
 * record and shows again, so a second invite link never replaces the keys already held.
 */
export function potTransition(current: PotRecord | null, event: PotEvent): PotRecord | null {
  switch (event.type) {
    case "added": {
      if (!current) return event.record
      if (current.hiddenAt === undefined) return null
      const { hiddenAt: _shown, ...shown } = current
      return shown
    }
    case "hidden":
      return current && current.hiddenAt === undefined ? { ...current, hiddenAt: event.at } : null
  }
}

export interface Pots {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<PotRecord>>
  /** Resolves once committed; to the record the store holds. */
  apply(address: string, event: PotEvent): Promise<PotRecord | null>
}

const isHex = (v: unknown): v is string => typeof v === "string" && /^0x[0-9a-f]+$/i.test(v)

/** A saved pot, or a throw that fails the load: a pot that does not read loses its funds. */
function potOf(value: unknown, key: string): PotRecord {
  const r = value as Partial<PotRecord> | null
  const valid =
    !!r &&
    isHex(r.address) &&
    r.address.toLowerCase() === key &&
    isHex(r.secret) &&
    isHex(r.classId) &&
    Number.isSafeInteger(r.chainId) &&
    Number.isSafeInteger(r.rollupVersion) &&
    isHex(r.invite) &&
    typeof r.name === "string" &&
    typeof r.addedAt === "number" &&
    (r.invites === undefined || (Array.isArray(r.invites) && r.invites.every(isHex)))
  if (!valid) throw new WalletError("unknown", `pot ${key} is damaged`)
  return r as PotRecord
}

export function createPots({ db }: { db: Database }): Pots {
  const store = strictRecords<PotRecord>(db, {
    prefix: "acct/pots",
    field: "address",
    check: potOf,
    async migrate(from) {
      if (from !== undefined) throw new WalletError("invariant", `pots: unknown version ${from}`)
    },
  })
  return {
    ready: store.ready,
    view: store.view,
    apply: (address, event) => store.update(address, (current) => potTransition(current, event)),
  }
}

export interface PotServiceDeps {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  account: Service<ObsidionAccount>
  token: Service<TokenService>
  teeSigner: Service<RegisteredTeeSigner>
}

/** The pots on chain as this account reaches them: the reads, and the service that sends. */
export interface PotChain {
  readonly service: Service<PotService>
  /** The pot `secret` derives, its keys in this PXE once. `classId` absent: today's class. */
  open(
    secret: string,
    classId?: string,
    signal?: AbortSignal,
  ): Promise<{ pots: PotService; pot: Pot }>
  /** A pot's state, read while a view subscribes. It fails until the pot's `open` lands. */
  readonly state: Query<[secret: string, classId: string], PotState>
}

export function openPotChain(query: QueryFactory, deps: PotServiceDeps): PotChain {
  // Building one cannot fail: its inputs are up.
  const potService = service(
    "pots",
    {
      from: [deps.wallet, deps.contractService, deps.account, deps.token, deps.teeSigner],
      retry: "manual",
    },
    async ([wallet, contractService, account, tokenService, teeSigner]): Promise<PotService> =>
      new PotService({ wallet, contractService, account, tokenService, teeSigner }),
  )
  const opened = new WeakMap<PotService, Map<string, Promise<Pot>>>()
  async function open(secret: string, classId?: string, signal?: AbortSignal) {
    const pots = await potService.ready(signal)
    const byKey = opened.get(pots) ?? new Map<string, Promise<Pot>>()
    opened.set(pots, byKey)
    const key = `${secret}:${classId ?? ""}`
    let pot = byKey.get(key)
    if (!pot) {
      // A failed registration is tried again on the next open.
      pot = pots
        .pot(Fr.fromHexString(secret), classId ? Fr.fromHexString(classId) : undefined)
        .catch((error: unknown) => {
          byKey.delete(key)
          throw error
        })
      byKey.set(key, pot)
    }
    return { pots, pot: await pot }
  }
  return {
    service: potService,
    open,
    state: query<[string, string], PotState>("potState", {
      load: async (secret, classId, signal) => {
        const { pots, pot } = await open(secret, classId, signal)
        return pots.read(pot)
      },
      poll: POT_POLL_MS,
      stale: POT_POLL_MS,
    }),
  }
}

/** The pots a list shows: every one not hidden here, newest first. */
export const listedPots = ({ records }: RecordSet<PotRecord>): PotRecord[] =>
  records.filter((r) => r.hiddenAt === undefined).sort((a, b) => b.addedAt - a.addedAt)

/** Before its expiry, after it, or once `close_down` counted its shares. */
export type PotPhase = "open" | "expired" | "closed"

export interface PotSummary {
  phase: PotPhase
  /** What the pot holds now. */
  balance: bigint
  /** What every member paid in, before any refund. */
  paidIn: bigint
  /** This account's seat; undefined until it joins. */
  me?: PotMember
  /** Proposals that can still run, newest first. */
  pending: PotProposalState[]
  /** Payments the pot made, newest first. */
  paidOut: PotProposalState[]
  /** What a refund pays this account now; undefined when it holds no shares or the pot is open. */
  refund?: bigint
}

/** The pot as `account` sees it, at the time the read's anchor block holds. */
export function potSummary(state: PotState, account: string): PotSummary {
  const me = state.members.find((m) => m.account.toString().toLowerCase() === account.toLowerCase())
  const shares = state.members.reduce((sum, m) => sum + m.shares, 0n)
  const refunded = state.refunded.reduce((sum, r) => sum + r.amount, 0n)
  const phase: PotPhase = state.refunds
    ? "closed"
    : state.anchorTime >= state.config.expiresAt
    ? "expired"
    : "open"
  const balance = state.refunds ? state.refunds.balance - refunded : shares - state.paid
  const newest = [...state.proposals].reverse()
  const pending = newest.filter(
    (p) => !p.executed && p.validUntil > state.anchorTime && phase === "open",
  )
  const owed =
    me && me.shares > 0n && phase !== "open"
      ? state.refunds
        ? potRefund(me.shares, state.refunds.shares, state.refunds.balance)
        : potRefund(me.shares, shares, shares - state.paid)
      : undefined
  return {
    phase,
    balance,
    paidIn: state.refunds ? state.refunds.shares : shares,
    ...(me ? { me } : {}),
    pending,
    paidOut: newest.filter((p) => p.executed),
    ...(owed !== undefined ? { refund: owed } : {}),
  }
}

/** Whether `account` approved the proposal, or proposed it. */
export const approvedBy = (proposal: PotProposalState, account: string): boolean =>
  proposal.approvers.some((a) => a.toString().toLowerCase() === account.toLowerCase())

/** Whether the proposal has the approvals to run. */
export const potReady = (proposal: PotProposalState, threshold: number): boolean =>
  proposal.approvers.length >= threshold
