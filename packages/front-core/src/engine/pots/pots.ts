import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  PotService,
  potRefund,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type Pot,
  type PotConfig,
  type PotMember,
  type PotProposal,
  type PotProposalState,
  type PotState,
  type RegisteredTeeSigner,
  type TokenService,
} from "@obsidion/sdk"
import type { Database } from "../store/database"
import { WalletError } from "../errors"
import type { DomainRecord } from "../operations/operationTransition"
import type { Operations } from "../operations/operations"
import type { RecordSet } from "../store/persistentStore"
import type { Query, QueryFactory } from "../runtime/query"
import { service, type Service } from "../runtime/service"
import { derived, memoryStore, type ReadonlyStore } from "../store/store"
import { strictRecords } from "../store/strictRecords"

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
  | { type: "added"; record: PotRecord }
  /** A later link's invite for an account that has not joined: the saved one may be taken. */
  | { type: "invited"; invite: string }
  | { type: "hidden"; at: number }

/**
 * The one place a pot record changes; `null` leaves it as it is. A pot added again keeps its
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
    case "invited":
      // A creator never hands out its own invite, so only an invitee's can be taken.
      return current && !current.invites && current.invite !== event.invite
        ? { ...current, invite: event.invite }
        : null
    case "hidden":
      return current && current.hiddenAt === undefined ? { ...current, hiddenAt: event.at } : null
  }
}

type Account = PotMember["account"]

/** One change a pot transaction makes to the pot's state. */
export type PotAction =
  /** `at`: unix seconds it was sent, the time a pot with no read is shown at. */
  | { type: "open"; config: PotConfig; invitees: Fr[]; at: bigint }
  | { type: "join"; member: PotMember }
  /** `from`: the member's shares when it was sent, so a read that holds the add adds nothing. */
  | { type: "add"; account: Account; amount: bigint; from: bigint }
  | { type: "propose"; proposal: PotProposal & { hash: Fr; proposer: Account } }
  | { type: "approve"; hash: Fr; account: Account }
  | { type: "pay"; hash: Fr }
  | { type: "close" }
  | { type: "refund"; account: Account }

/** A pot transaction this page sent, and what it does to the pot once it lands. */
export interface PotSend {
  operationId: string
  /** The pot's address, lowercase. */
  pot: string
  actions: PotAction[]
}

export interface Pots {
  readonly ready: Promise<void>
  readonly view: ReadonlyStore<RecordSet<PotRecord>>
  /** Resolves once committed; to the record the store holds. */
  apply(address: string, event: PotEvent): Promise<PotRecord | null>
  /** This page's pot transactions whose operation has not ended, oldest first. */
  readonly sending: ReadonlyStore<readonly PotSend[]>
  /** Lists `send` until its operation ends. */
  show(send: PotSend): void
  /** Takes back a send whose operation left no record, such as one a closed prompt stopped. */
  drop(operationId: string): void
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

const sameSends = (a: readonly PotSend[], b: readonly PotSend[]) =>
  a.length === b.length && a.every((send, i) => send === b[i])

export function createPots({
  db,
  operations,
}: {
  db: Database
  operations: Pick<Operations, "view">
}): Pots {
  const store = strictRecords<PotRecord>(db, {
    prefix: "acct/pots",
    field: "address",
    check: potOf,
    async migrate(from) {
      if (from !== undefined) throw new WalletError("invariant", `pots: unknown version ${from}`)
    },
  })
  const shown = memoryStore<readonly PotSend[]>([])
  return {
    ready: store.ready,
    view: store.view,
    apply: (address, event) => store.update(address, (current) => potTransition(current, event)),
    // An operation not saved yet counts as running, so a send shows from its `show`.
    sending: derived(
      [shown.readonly, operations.view],
      (sends, { records }) => {
        const ended = new Set(
          records.filter((r) => r.endedAt !== undefined).map((r) => r.operationId),
        )
        return sends.filter((send) => !ended.has(send.operationId))
      },
      sameSends,
    ),
    show: (send) => shown.update((sends) => [...sends, send]),
    drop: (operationId) =>
      shown.update((sends) => sends.filter((send) => send.operationId !== operationId)),
  }
}

export interface PotServiceDeps {
  wallet: Service<ObsidionWallet>
  contractService: Service<ContractService>
  account: Service<ObsidionAccount>
  token: Service<TokenService>
  teeSigner: Service<RegisteredTeeSigner>
}

/** The pots on chain as this account reaches them: each pot opened in this PXE, and its reads. */
export interface PotChain {
  /** The pot `secret` derives under `classId`, its keys in this PXE once. */
  open(
    secret: string,
    classId: string,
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
  async function open(secret: string, classId: string, signal?: AbortSignal) {
    const pots = await potService.ready(signal)
    const byKey = opened.get(pots) ?? new Map<string, Promise<Pot>>()
    opened.set(pots, byKey)
    const key = `${secret}:${classId}`
    let pot = byKey.get(key)
    if (!pot) {
      // A failed registration is tried again on the next open.
      pot = pots
        .pot(Fr.fromHexString(secret), Fr.fromHexString(classId))
        .catch((error: unknown) => {
          byKey.delete(key)
          throw error
        })
      byKey.set(key, pot)
    }
    return { pots, pot: await pot }
  }
  return {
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
  /** This account's seat; undefined until it joins. */
  me?: PotMember
  /** Proposals that can still run, newest first. */
  pending: PotProposalState[]
  /** Payments the pot made, newest first. */
  paidOut: PotProposalState[]
  /** What a refund pays this account now; undefined when it holds no shares or the pot is open. */
  refund?: bigint
}

/** Every share, and what `close_down` counts as left for them. */
function sharesLeft(state: PotState): { shares: bigint; left: bigint } {
  const shares = state.members.reduce((sum, m) => sum + m.shares, 0n)
  // Runs can also spend notes sent to the pot outside the shares.
  return { shares, left: shares > state.paid ? shares - state.paid : 0n }
}

/** The pot as `account` sees it, at the time the read's anchor block holds. */
export function potSummary(state: PotState, account: string): PotSummary {
  const me = state.members.find((m) => m.account.toString().toLowerCase() === account.toLowerCase())
  const { shares, left } = sharesLeft(state)
  const refunded = state.refunded.reduce((sum, r) => sum + r.amount, 0n)
  const phase: PotPhase = state.refunds
    ? "closed"
    : state.anchorTime >= state.config.expiresAt
    ? "expired"
    : "open"
  const balance = state.refunds ? state.refunds.balance - refunded : left
  const newest = [...state.proposals].reverse()
  const owed =
    me && me.shares > 0n && phase !== "open"
      ? state.refunds
        ? potRefund(me.shares, state.refunds.shares, state.refunds.balance)
        : potRefund(me.shares, shares, left)
      : undefined
  return {
    phase,
    balance,
    ...(me ? { me } : {}),
    pending: newest.filter((p) => p.live),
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

/** Whether `account`'s approval is the last one the proposal lacks, so it can run with it. */
export const completesApprovals = (
  proposal: PotProposalState,
  account: string,
  threshold: number,
): boolean => !approvedBy(proposal, account) && proposal.approvers.length + 1 === threshold

/** What a projected pot shows that no read holds yet. */
export interface PotUnsettled {
  /** The pot's `open` has not landed. */
  opening: boolean
  /** The accounts whose seat or shares a transaction changes, lowercase. */
  members: readonly string[]
  /** The proposals a transaction makes, approves or pays, by hash. */
  proposals: readonly string[]
}

/** A pot no transaction of this page changes. */
export const POT_SETTLED: PotUnsettled = { opening: false, members: [], proposals: [] }

/** `state` once `action` lands; `state` itself when it holds the action or cannot take it. */
function withAction(state: PotState, action: PotAction): PotState {
  const member = (account: Account) => state.members.find((m) => m.account.equals(account))
  const proposal = (hash: Fr) => state.proposals.find((p) => p.hash.equals(hash))
  const withMember = (next: PotMember) =>
    state.members.map((m) => (m.account.equals(next.account) ? next : m))
  const withProposal = (next: PotProposalState) =>
    state.proposals.map((p) => (p.hash.equals(next.hash) ? next : p))
  switch (action.type) {
    case "open":
      return state
    case "join": {
      const { invitee, account } = action.member
      if (state.members.some((m) => m.invitee.equals(invitee) || m.account.equals(account))) {
        return state
      }
      const seat = (m: PotMember) => state.invitees.findIndex((i) => i.equals(m.invitee))
      const members = [...state.members, action.member].sort((a, b) => seat(a) - seat(b))
      return { ...state, members }
    }
    case "add": {
      const current = member(action.account)
      const shares = action.from + action.amount
      return current && current.shares < shares
        ? { ...state, members: withMember({ ...current, shares }) }
        : state
    }
    case "propose": {
      const { hash, proposer, validUntil } = action.proposal
      if (proposal(hash)) return state
      const live = state.anchorTime < validUntil && state.anchorTime < state.config.expiresAt
      const proposed = { ...action.proposal, executed: false, live, approvers: [proposer] }
      return { ...state, proposals: [...state.proposals, proposed] }
    }
    case "approve": {
      const current = proposal(action.hash)
      if (!current?.live || current.approvers.some((a) => a.equals(action.account))) return state
      const approvers = [...current.approvers, action.account]
      return { ...state, proposals: withProposal({ ...current, approvers }) }
    }
    case "pay": {
      const current = proposal(action.hash)
      if (!current || current.executed) return state
      const paid = { ...current, executed: true, live: false, approvers: [] }
      return { ...state, paid: state.paid + current.amount, proposals: withProposal(paid) }
    }
    case "close": {
      if (state.refunds) return state
      const { shares, left } = sharesLeft(state)
      return { ...state, refunds: { shares, balance: left } }
    }
    case "refund": {
      const current = member(action.account)
      if (!current || current.shares === 0n || !state.refunds) return state
      const { account, shares } = current
      const amount = potRefund(shares, state.refunds.shares, state.refunds.balance)
      return {
        ...state,
        members: withMember({ ...current, shares: 0n }),
        refunded: [...state.refunded, { account, shares, amount }],
      }
    }
  }
}

/**
 * The pot as it reads once `actions` land, and what of it waits on them. An action the read holds
 * changes nothing, so a read that lands ahead of its operation's end is not counted twice.
 * Undefined for a pot with no read and no `open` among the actions.
 */
export function projectPot(
  read: PotState | undefined,
  actions: readonly PotAction[],
): { state: PotState; unsettled: PotUnsettled } | undefined {
  const open = actions.find((a) => a.type === "open")
  let state: PotState | undefined =
    read ??
    (open && {
      config: open.config,
      invitees: open.invitees,
      members: [],
      paid: 0n,
      refunded: [],
      proposals: [],
      anchorBlock: 0,
      anchorTime: open.at,
    })
  if (!state) return undefined
  if (!actions.length) return { state, unsettled: POT_SETTLED }
  const members: string[] = []
  const proposals: string[] = []
  const mark = (marked: string[], key: { toString(): string }) => {
    const text = key.toString().toLowerCase()
    if (!marked.includes(text)) marked.push(text)
  }
  for (const action of actions) {
    const next = withAction(state, action)
    if (next === state) continue
    state = next
    if (action.type === "join") mark(members, action.member.account)
    else if (action.type === "add" || action.type === "refund") mark(members, action.account)
    else if (action.type === "propose") mark(proposals, action.proposal.hash)
    else if (action.type === "approve" || action.type === "pay") mark(proposals, action.hash)
  }
  return { state, unsettled: { opening: !read, members, proposals } }
}
