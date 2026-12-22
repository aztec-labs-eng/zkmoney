import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { keccak256 } from "@aztec-labs/foundation/crypto/keccak"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Address, Hex, PublicClient } from "viem"
import type { OxideEnvTuple, RegistrationSchedule, SipaGeneration } from "@obsidion/core/types"
import { sipaFactoryFor, sipaGenerations, type SipaIntentName } from "@obsidion/core/oxide"
import { registrationFloor } from "@obsidion/core/constants"
import {
  directAnnouncementIntentHash,
  fetchSipaEvents,
  readBlessedImplementations,
  readBlockTimeMs,
  readDepositFee,
  readDepositSIPAImplementation,
  readRegistrationSIPAImplementation,
  readSipaCloneArgs,
  readSipaCloneImplementation,
  readSipaDepositsConsumed,
  readSipaIntent,
  readSweepEmitters,
  type PortalDeposit,
  type SipaEvent,
  type TokenTransfer,
  type TypedIntent,
  computeStealthRecipientHash,
  deriveRecoveryAddress,
  type SipaK1Point,
} from "@obsidion/sdk"
import { logger } from "../utils/logger"
import { bestEffort, WalletError } from "../engine/errors"

import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { computeSIPAAddress } from "@obsidion/l1-contracts/sipa_address.js"
import { computeIntentSIPAAddress } from "@obsidion/l1-contracts/intent_sipa_address.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import { computeLegacySIPAAddress } from "@obsidion/l1-contracts/legacy_sipa_address.js"
import {
  deploymentSipaRoute,
  sipaRecordIntent,
  sipaRecordIntentOf,
  sipaRecordRoute,
} from "./sipaRoute"
import {
  sipaDefaultRow,
  sipaIntentRows,
  sipaRowByFunding,
  sipaRowByL2Token,
  sipaRowCredit,
  sipaRowFundingTokens,
  sipaRowSweepTokens,
  sipaSweepRow,
  type SipaRow,
} from "./sipaRows"
import {
  firstFunding,
  isNativeEth,
  NATIVE_ETH,
  inRowUnits,
  readSipaFunding,
  sweptFunding,
  type SipaFundingToken,
} from "./sipaFunding"
import { observeSipas, type ObservedSweep, type ObservedSipa } from "./sipaObservation"
import {
  resolverPaymentFields,
  selfDeployment,
  type ResolverCandidate,
  type SipaDeployment,
} from "./resolverPayments"
import {
  directDepositKey,
  directDepositSettled,
  isSettledSipaPhase,
  isUnfundedSipaDeposit,
  maybeMisfiled,
  sipaCursorKey,
  sipaSetsKey,
  sipaDepositId,
  sipaDepositTransition,
  sipaSweepFields,
  type SipaDepositEvent,
  type SipaDepositFields,
  type SipaDeposit,
  type SipaDeposits,
  type SipaObservation,
  type SIPAPendingSweep,
  type SIPASweep,
} from "../engine/deposits/sipaDeposits"
import type { Database } from "../engine/store/database"

const SCAN_REORG_OVERLAP_BLOCKS = 128n

export const SWEEP_OVERDUE_MS = 60 * 60_000

export const REPUBLISH_INTERVAL_MS = 24 * 60 * 60_000

const FRESH_WINDOW_MS = 10 * 60_000

const SIPA_DEFAULT_LOOKBACK_BLOCKS = 50_000n

function isInFlight(record: SipaDeposit | null, now: number): boolean {
  if (!record) return true
  if (record.phase === "sweeping" || record.phase === "pendingClaim") return true
  if (isSettledSipaPhase(record.phase)) return false
  if (record.replayed) return false
  return now - record.startTime < FRESH_WINDOW_MS
}

export type RegistrationScheduleAnswer = RegistrationSchedule | "unsweepable" | null | undefined

export interface SipaScanDeps {
  now: () => number
  publicClient: PublicClient
  wallet: Pick<Wallet, "getPrivateEvents">
  node: Pick<AztecNode, "findLeavesIndexes" | "getBlockNumber">
  masterNullifierHidingKey: GrumpkinScalar
  readConsumed?: (l2Token: AztecAddress, messageKeys: readonly Hex[]) => Promise<boolean[]>
  discover: boolean
  store: Pick<SipaDeposits, "byRecipient" | "get" | "applyAll">
  db: Pick<Database, "get" | "write">
  tuple: OxideEnvTuple
  recipient: AztecAddress
  stealthPublicKey: SipaK1Point
  recoveryAccount: Address
  rows: readonly SipaRow[]
  txAmountCap: (row: SipaRow) => Promise<bigint>
  l1ChainId: number
  networkId: string
  resolverCandidates?: readonly ResolverCandidate[]
  selfCandidates?: (
    deployment: SipaDeployment,
    records: readonly SipaDeposit[],
    salts: ReadonlySet<string>,
  ) => Promise<readonly ResolverCandidate[]>
  registrationScheduleFor?: (sipa: Address) => RegistrationScheduleAnswer
  historyStartBlock?: (head: bigint) => Promise<bigint>
  republishes?: boolean
  signal?: AbortSignal
}

export function stopIfAborted(signal: AbortSignal | undefined, label: string): void {
  if (signal?.aborted) throw new WalletError("aborted", `${label} aborted`)
}

export interface SipaScanResult {
  discovered: number
  active: number
  pendingSettlement: number
  recoverable: number
  failed: number
  complete: boolean
  replaying: boolean
  resolverFunded: number
  found: number
  republished: number
  chainTime?: number
}

export async function scanSipaDeposits(callerDeps: SipaScanDeps): Promise<SipaScanResult> {
  const recipient = callerDeps.recipient.toString()
  const live = () => stopIfAborted(callerDeps.signal, "sipaScan")
  live()
  const startRecords = await callerDeps.store.byRecipient(recipient)
  const deps: PassDeps = {
    ...callerDeps,
    publicClient: passClient(callerDeps.publicClient),
    store: workingSet(startRecords, callerDeps.now),
    saved: callerDeps.store,
  }
  const { tuple } = deps
  if (!sipaFactoryFor(tuple, "deposit") || !deps.rows.length) {
    throw new WalletError("config.invalid", "the manifest lacks the SIPA factory or table rows")
  }

  const result: SipaScanResult = {
    discovered: 0,
    active: 0,
    pendingSettlement: 0,
    recoverable: 0,
    failed: 0,
    complete: false,
    replaying: false,
    resolverFunded: 0,
    found: 0,
    republished: 0,
  }

  let registrationRead: Promise<EthAddress> | undefined
  const registrationImplementation = () =>
    (registrationRead ??= readRegistrationSIPAImplementation(deps.publicClient, tuple).then(
      (address) => EthAddress.fromString(address),
    ))
  const [implementation, read, head] = await Promise.all([
    readDepositSIPAImplementation(deps.publicClient, tuple),
    deps.discover ? readRowEvents(deps) : Promise.resolve([]),
    deps.publicClient.getBlockNumber({ cacheTime: 0 }),
    deps.discover && deps.store.list().some((r) => r.intent === "registration")
      ? Promise.allSettled([registrationImplementation()])
      : undefined,
  ])
  live()
  const depositImplementation = EthAddress.fromString(implementation)
  const events = await recordDirectAnnouncements(deps, read)

  const seen = new Set<string>()
  const kinds = await Promise.all(events.map((event) => eventKind(event, deps.recipient)))
  const eventKey = (i: number) => pinKey(events[i]!.sharedSecretSalt.toString(), kinds[i]!)
  const recipientKey = recipient.toLowerCase()

  const localByKey = new Map<string, Address[]>()
  for (const r of deps.store.list()) {
    if (!r.messageSecret || r.recipientL2Address?.toLowerCase() !== recipientKey) continue
    for (const kind of recordKinds(r)) {
      const key = pinKey(r.messageSecret, kind)
      localByKey.set(key, [...(localByKey.get(key) ?? []), r.sipaAddress])
    }
  }

  const now = deps.now()

  const fees = new Map<string, Promise<bigint>>()
  const feeFor = (intent: TypedIntent, row: SipaRow, record?: SipaDeposit | null) => {
    const recorded = record ? sipaRecordRoute(record) : undefined
    const pinned = deploymentSipaRoute(tuple, intent, row.token.address)
    const route = recorded
      ? { ...pinned, forwardingTable: recorded.forwardingTable, rowKey: recorded.rowKey }
      : pinned
    const key = `${String(
      route.rowKey,
    )}:${row.portal.toLowerCase()}:${route.forwardingTable.toLowerCase()}`
    const cached = fees.get(key)
    if (cached) return cached
    const pending = readDepositFee(deps.publicClient, route)
    fees.set(key, pending)
    pending.catch(() => {
      if (fees.get(key) === pending) fees.delete(key)
    })
    return pending
  }
  const caps = new Map<string, Promise<bigint>>()
  const txAmountCap = (row: SipaRow) => {
    const key = row.portal.toLowerCase()
    if (!caps.has(key)) caps.set(key, deps.txAmountCap(row))
    return caps.get(key)!
  }
  const fundingTokens = sipaRowFundingTokens(deps.rows)
  let historyFailed = false
  let startRead: Promise<bigint | undefined> | undefined
  const historyStart = () =>
    (startRead ??= bestEffort(
      "scan.incomplete",
      (deps.historyStartBlock?.(head) ?? Promise.resolve(undefined)).then((block) => ({ block })),
    ).then((read) => {
      if (!read) historyFailed = true
      return read?.block
    }))
  let complete = true
  const finish = () => {
    result.complete = complete && !historyFailed && result.failed === 0
    return result
  }
  let blessedRead: Promise<EthAddress[]> | undefined
  const addPasskeyImplementations = () =>
    (blessedRead ??= (async () =>
      readBlessedImplementations(
        deps.publicClient,
        tuple,
        SipaIntent.AddPasskey,
        (await historyStart()) ?? lookbackStart(head),
      ))().then((addresses) => addresses.map((address) => EthAddress.fromString(address))))
  const generations = sipaGenerations(tuple)
  const vouchedClone = async (clone: Address) => {
    for (const generation of generations) {
      const intent = sipaRecordIntentOf(await readSipaIntent(deps.publicClient, generation, clone))
      if (intent !== null) return { intent, generation }
    }
    return null
  }
  const cloneImplementation = async (clone: Address) => {
    const implementation = await readSipaCloneImplementation(deps.publicClient, tuple, clone)
    return /^0x0+$/i.test(implementation) ? undefined : EthAddress.fromString(implementation)
  }
  const recordWrites: (() => void)[] = []
  let l2HeadRead: Promise<number> | undefined
  const run: SyncRunContext = {
    retryFrom: new Map(),
    head,
    now,
    feeFor,
    registrationImplementation,
    addPasskeyImplementations,
    vouchedClone,
    cloneImplementation,
    txAmountCap,
    fundingTokens,
    record: (write) => void recordWrites.push(write),
    pending: [],
    incomplete: () => {
      complete = false
    },
    l2Head: () => (l2HeadRead ??= deps.node.getBlockNumber().then(Number)),
  }

  result.replaying = events.some((_, i) => !localByKey.has(eventKey(i)))
  const eventPins = new Map<string, number>()
  events.forEach((_, i) => {
    const key = eventKey(i)
    if (!eventPins.has(key)) eventPins.set(key, localByKey.get(key)?.length ?? 1)
  })
  const eventless = deps.store
    .list()
    .filter(
      (r) =>
        !!r.messageSecret &&
        r.recipientL2Address?.toLowerCase() === recipientKey &&
        !(r.direct && directDepositSettled(r)) &&
        !recordSeen({ ...r, messageSecret: r.messageSecret }, new Set(eventPins.keys())),
    )
  const attempt = async <T>(label: string, step: () => Promise<T>): Promise<T | undefined> => {
    const done = await bestEffort(
      "scan.incomplete",
      (async () => ({ value: await step() }))().catch((error: unknown) => {
        throw new WalletError("scan.incomplete", label, { cause: error })
      }),
    )
    if (!done) result.failed += 1
    return done?.value
  }

  {
    const planned: PlannedEvent[] = []
    const unplanned: Address[] = []
    for (const [i, event] of events.entries()) {
      const key = eventKey(i)
      if (seen.has(key)) continue
      seen.add(key)
      for (const pin of localByKey.get(key) ?? [undefined]) {
        const plan = await attempt("event", () =>
          planEvent(deps, event, depositImplementation, run, pin),
        )
        if (plan) planned.push(plan)
        else if (pin) unplanned.push(pin)
      }
    }
    for (const r of eventless) {
      const plan = await attempt("record", () => {
        const pseudo: SipaEvent = {
          sharedSecretSalt: Fr.fromString(r.messageSecret!),
          resweepable: false,
          intentHash: NO_EVENT_INTENT,
        }
        return planEvent(deps, pseudo, depositImplementation, run, r.sipaAddress)
      })
      if (plan) planned.push(plan)
      else unplanned.push(r.sipaAddress)
    }

    const portals = [...new Set(deps.rows.map((row) => row.portal.toLowerCase()))] as Address[]
    const [cursors, readSets] = await Promise.all([
      Promise.all(
        portals.map(async (portal) => {
          const saved = await deps.db.get(sipaCursorKey(portal, recipient))
          return saved === undefined ? undefined : BigInt(saved)
        }),
      ),
      deps.db.get(sipaSetsKey(recipient)),
    ])
    const sets = priorSetsKey(tuple)
    const newSets = deps.discover && (readSets ?? "") !== sets
    const cursor =
      cursors.some((c) => c === undefined) || newSets
        ? undefined
        : cursors.reduce((min, c) => (c! < min! ? c : min))
    if (
      !deps.discover &&
      cursor !== undefined &&
      head <= cursor &&
      unplanned.length === 0 &&
      planned.every((p) => p.owner?.observedFrom && !p.owner.rescanFrom) &&
      !deps.resolverCandidates?.length
    )
      return finish()
    const owners = [...planned.map((p) => p.owner), ...unplanned.map((a) => deps.store.get(a))]
    const backfillFrom = owners.some((owner) => windowStart(owner, cursor) === undefined)
      ? (await historyStart()) ?? lookbackStart(head)
      : 0n
    for (const address of unplanned) {
      const record = deps.store.get(address)
      const start = windowStart(record, cursor) ?? (record?.observedFrom ? backfillFrom : undefined)
      if (start !== undefined) run.record(markForRescan(deps, address, start))
    }
    const windowOf = (plan: PlannedEvent) => {
      const start = windowStart(plan.owner, cursor)
      return {
        fromBlock: start ?? backfillFrom,
        backfilled: start === undefined,
        complete: start !== undefined || !historyFailed,
      }
    }
    const self = selfDeployment(tuple, implementation, deps.recoveryAccount, fundingTokens)
    const salts = new Set(events.map((event) => event.sharedSecretSalt.toString()))
    const own =
      deps.discover && self && deps.selfCandidates
        ? await deps.selfCandidates(self, deps.store.list(), salts)
        : []
    const candidates = [...(deps.resolverCandidates ?? []), ...own]
    const { observed, strays, held, chainTime } = await observeSipas(deps.publicClient, {
      portals,
      holdings: candidates.map((c) => c.sipaAddress),
      tokens: [...new Set(fundingTokens.map((t) => t.address.toLowerCase()))] as Address[],
      head,
      subjects: planned.flatMap((plan) =>
        plan.addresses.map((address) => ({
          address,
          commitment: (plan.owner?.recipientHash || plan.recipientCommitment.toString()) as Hex,
          fromBlock: windowOf(plan).fromBlock,
          inflows:
            (!plan.owner?.fundingFromAddress || (!!plan.owner && claimedBefore(plan.owner))) &&
            !plan.owner?.direct,
          ...(plan.owner?.direct ? { direct: true } : {}),
        })),
      ),
    })

    live()
    if (chainTime !== undefined) result.chainTime = Number(chainTime) * 1000
    await adoptStrays(deps, run, planned, strays)
    for (const candidate of candidates) {
      const balances = held.get(candidate.sipaAddress.toLowerCase())
      if (!balances || deps.store.get(candidate.sipaAddress)) continue
      const fields = resolverPaymentFields(candidate, balances, {
        recipient: deps.recipient,
        l1ChainId: deps.l1ChainId,
        networkId: deps.networkId,
        now,
      })
      if (!fields) continue
      const address = candidate.sipaAddress
      const { day, nonce } = candidate
      const slot = own.includes(candidate) ? { slot: { day, nonce } } : {}
      deps.store.apply(address, { type: "discovered", fields: { ...fields, ...slot } })
      if (deps.republishes !== false && fields.tokenAddress !== NATIVE_ETH.address)
        deps.store.apply(address, {
          type: "broadcastOwed",
          address,
          owed: { kind: "deposit", source: { type: "slot" }, fundedAt: now },
          at: now,
        })
      result.resolverFunded += 1
    }

    const due: DueScan[] = []
    for (const plan of planned) {
      const window = windowOf(plan)
      if (!plan.candidatesKnown) rereadFrom(run, plan.addresses[0]!, window.fromBlock)
      if (!plan.addresses.every((address) => observed.has(address.toLowerCase()))) {
        result.failed += 1
        run.record(markForRescan(deps, plan.addresses[0]!, window.fromBlock))
        continue
      }
      const scans = await attempt("event", () => finishEvent(plan, observed, window, result, run))
      if (scans) due.push(...scans)
      else run.record(markForRescan(deps, plan.addresses[0]!, window.fromBlock))
    }
    await prefetchSweepReads(deps, due)
    for (const scan of due) {
      live()
      const scanned = await bestEffort(
        "scan.incomplete",
        scanOne(scan)
          .then(() => true)
          .catch((error: unknown) => {
            throw new WalletError("scan.incomplete", scan.sipaAddress, { cause: error })
          }),
      )
      if (scanned) continue
      result.failed += 1
      run.record(markForRescan(deps, scan.sipaAddress, scan.fromBlock))
    }
    await markSpent(deps, run.pending)
    live()
    for (const write of recordWrites) write()
    const advanced = portals.filter((_, i) => cursors[i] !== undefined || !historyFailed)
    const saved = await bestEffort(
      "storage.unavailable",
      deps.db
        .write(async (w) => {
          await deps.saved.applyAll(deps.store.events, w)
          live()
          for (const portal of advanced) w.put(sipaCursorKey(portal, recipient), head.toString())
          if (newSets && !historyFailed) w.put(sipaSetsKey(recipient), sets)
        })
        .then(() => true),
    )
    if (saved) {
      result.found = foundCount(startRecords, deps.store.list())
      result.republished = deps.store.events.filter(
        ([, e]) => e.type === "broadcastRepublish",
      ).length
    } else {
      live()
      result.failed += 1
    }
  }

  return finish()
}

async function recordDirectAnnouncements(
  deps: PassDeps,
  events: readonly RowEvent[],
): Promise<SipaEvent[]> {
  const rest: SipaEvent[] = []
  for (const { event, l2Token } of events) {
    const commitment = await directAnnouncementOf(event, deps.recipient)
    if (!commitment) {
      rest.push(event)
      continue
    }
    const key = directDepositKey(commitment)
    const row = sipaRowByL2Token(deps.rows, l2Token)!
    deps.store.apply(key, {
      type: "discovered",
      fields: {
        sipaAddress: key,
        phase: "broadcast",
        replayed: true,
        recipientL2Address: deps.recipient.toString(),
        messageSecret: event.sharedSecretSalt.toString(),
        recipientHash: commitment,
        recoveryAddress: "",
        l1ChainId: deps.l1ChainId,
        networkId: deps.networkId,
        amountAtomic: "0",
        tokenSymbol: row.token.symbol,
        tokenAddress: row.token.address,
        tokenDecimals: row.token.decimals,
        startTime: deps.now(),
        direct: { recipientCommitment: commitment, portal: row.portal },
        fee: "0",
      },
    })
  }
  return rest
}

async function directAnnouncementOf(
  event: SipaEvent,
  recipient: AztecAddress,
): Promise<Hex | undefined> {
  const commitment = (
    await computeStealthRecipientHash(event.sharedSecretSalt, recipient)
  ).toString() as Hex
  if (!/^0x[0-9a-fA-F]{64}$/.test(commitment) || !/^0x[0-9a-fA-F]+$/.test(event.intentHash))
    return undefined
  return BigInt(event.intentHash) === BigInt(directAnnouncementIntentHash(commitment))
    ? (commitment.toLowerCase() as Hex)
    : undefined
}

function priorSetsKey(tuple: OxideEnvTuple): string {
  return (tuple.priorSipaGenerations ?? [])
    .map((g) =>
      [
        g.sipaFactory,
        g.forwardingTable,
        g.depositSIPAImplementation,
        g.registrationSIPAImplementation,
      ].join(":"),
    )
    .join(",")
    .toLowerCase()
}

function windowStart(owner: SipaDeposit | null, cursor: bigint | undefined): bigint | undefined {
  if (cursor === undefined || !owner?.observedFrom) return undefined
  const steady = bigMax(cursor - SCAN_REORG_OVERLAP_BLOCKS, 0n)
  const rescan = owner.rescanFrom ? BigInt(owner.rescanFrom) : undefined
  return rescan !== undefined && rescan < steady ? rescan : steady
}

function foundCount(before: readonly SipaDeposit[], after: readonly SipaDeposit[]): number {
  const was = new Map(before.map((r) => [sipaDepositId(r.sipaAddress), r]))
  return after.filter((r) => {
    const prior = was.get(sipaDepositId(r.sipaAddress))
    const swept = new Set(prior?.pendingSweeps?.map((s) => s.inboxIndex))
    return (
      (r.phase === "sweeping" && prior?.phase !== "sweeping") ||
      !!r.pendingSweeps?.some((s) => !swept.has(s.inboxIndex))
    )
  }).length
}

interface WorkingSet {
  get(address: string): SipaDeposit | null
  list(): SipaDeposit[]
  apply(address: string, event: SipaDepositEvent): void
  readonly events: (readonly [string, SipaDepositEvent])[]
}

function workingSet(records: readonly SipaDeposit[], now: () => number): WorkingSet {
  const held = new Map(records.map((r) => [sipaDepositId(r.sipaAddress), r]))
  const events: (readonly [string, SipaDepositEvent])[] = []
  return {
    events,
    get: (address) => held.get(sipaDepositId(address)) ?? null,
    list: () => [...held.values()],
    apply(address, event) {
      const id = sipaDepositId(address)
      const before = held.get(id)
      const next = sipaDepositTransition(before, event, now())
      if (next === undefined || JSON.stringify(next) === JSON.stringify(before)) return
      if (next === null) held.delete(id)
      else held.set(id, next)
      events.push([address, event])
    },
  }
}

type PassDeps = Omit<SipaScanDeps, "store"> & {
  store: WorkingSet
  saved: SipaScanDeps["store"]
}

async function recordAnywhere(deps: PassDeps, address: string): Promise<SipaDeposit | null> {
  return deps.store.get(address) ?? (await deps.saved.get(address)) ?? null
}

function observe(
  deps: PassDeps,
  address: string,
  fields: SipaObservation,
  ledger?: SIPASweep,
): void {
  deps.store.apply(address, { type: "observed", fields, ...(ledger ? { ledger } : {}) })
}

function lookbackStart(head: bigint): bigint {
  return head > SIPA_DEFAULT_LOOKBACK_BLOCKS ? head - SIPA_DEFAULT_LOOKBACK_BLOCKS : 0n
}

async function adoptStrays(
  deps: PassDeps,
  run: SyncRunContext,
  planned: readonly PlannedEvent[],
  strays: readonly PortalDeposit[],
): Promise<void> {
  if (strays.length === 0) return
  const byCommitment = new Map(
    planned.map((plan) => [
      (plan.owner?.recipientHash || plan.recipientCommitment.toString()).toLowerCase(),
      plan,
    ]),
  )
  await Promise.all(
    strays.map(async (deposit) => {
      const plan = byCommitment.get(deposit.recipientCommitment.toLowerCase())
      if (!plan) return
      const tracked = await bestEffort(
        "scan.incomplete",
        (async () => {
          for (const sipa of await readSweepEmitters(
            deps.publicClient,
            deposit.txHash,
            deposit.index,
          )) {
            if (await recordAnywhere(deps, sipa)) return
            const vouched = await run.vouchedClone(sipa)
            if (!vouched) continue
            const { intent } = vouched
            const origin = (await cloneOrigin(deps, plan, sipa, vouched)) ?? plan.originOf(sipa)
            logger.info(
              `[sipaScan] tracking ${sipa}: it swept deposit ${deposit.index} to this wallet`,
            )
            deps.store.apply(sipa, {
              type: "discovered",
              fields: {
                sipaAddress: sipa,
                phase: "broadcast",
                replayed: true,
                recipientL2Address: deps.recipient.toString(),
                messageSecret: plan.sharedSecretSalt.toString(),
                recipientHash: deposit.recipientCommitment,
                recoveryAddress: plan.accountProtocol ? "" : plan.recoveryAddress.toString(),
                l1ChainId: deps.l1ChainId,
                networkId: deps.networkId,
                amountAtomic: "0",
                tokenSymbol: sipaDefaultRow(deps.tuple, deps.rows, intent).token.symbol,
                startTime: deps.now(),
                tokenAddress: sipaDefaultRow(deps.tuple, deps.rows, intent).token.address,
                ...(origin ? { origin } : {}),
                ...(intent ? { intent } : {}),
              },
            })
            run.incomplete()
            return
          }
        })()
          .then(() => true)
          .catch((error: unknown) => {
            throw new WalletError("scan.incomplete", `deposit ${deposit.index}`, { cause: error })
          }),
      )
      if (tracked) return
      run.incomplete()
      rereadFrom(run, plan.addresses[0]!, deposit.blockNumber)
    }),
  )
}

async function cloneOrigin(
  deps: PassDeps,
  plan: PlannedEvent,
  clone: Address,
  vouched: { intent: SipaDeposit["intent"]; generation: SipaGeneration },
): Promise<SipaDeposit["origin"]> {
  if (!plan.accountProtocol) return undefined
  const { generation } = vouched
  const [implementation, args] = await Promise.all([
    readSipaCloneImplementation(deps.publicClient, generation, clone),
    readSipaCloneArgs(deps.publicClient, generation, clone),
  ])
  if (args.recoveryCommitment.toLowerCase() !== plan.recoveryCommitment!.toString().toLowerCase())
    return undefined
  return plan.originFor(
    EthAddress.fromString(implementation),
    typeOf(vouched.intent),
    { ...generation, forwardingTable: args.forwardingTable },
    args,
  )
}

function rereadFrom(run: SyncRunContext, owner: Address, block: bigint) {
  const key = owner.toLowerCase()
  const known = run.retryFrom.get(key)
  if (known === undefined || block < known) run.retryFrom.set(key, block)
}

function markForRescan(deps: PassDeps, sipaAddress: Address, fromBlock: bigint) {
  return () => {
    const stored = deps.store.get(sipaAddress)
    if (!stored?.observedFrom) return
    if (stored.rescanFrom && BigInt(stored.rescanFrom) <= fromBlock) return
    observe(deps, sipaAddress, { rescanFrom: fromBlock.toString() })
  }
}

function attributeFunding(
  deps: PassDeps,
  sipaAddress: Address,
  run: SyncRunContext,
  inflows: readonly TokenTransfer[],
): bigint | undefined {
  const found = firstFunding(
    run.fundingTokens.map((token) =>
      inflows
        .filter((flow) => flow.token.toLowerCase() === token.address.toLowerCase())
        .map((flow) => ({
          from: flow.from,
          amount: flow.value,
          blockNumber: flow.blockNumber,
          txHash: flow.txHash,
        })),
    ),
    run.fundingTokens,
  )
  if (!found) return undefined
  const { transfer: first, token: fundedWith } = found

  const current = deps.store.get(sipaAddress)
  const patch: Partial<SipaDeposit> = {
    fundingTxHash: first.txHash,
    fundingFromAddress: first.from,
    fundingTokenSymbol: fundedWith.symbol,
  }
  if (current?.netAmount == null) {
    patch.tokenAddress = fundedWith.address
    patch.tokenSymbol = fundedWith.symbol
    patch.tokenDecimals = fundedWith.decimals
    if (current) {
      const row = sipaRowByFunding(deps.rows, fundedWith.address)
      patch.fee = feeOnRow(deps, current, current.intent, row, undefined)
    }
  }
  if (!current?.walletAddress) patch.walletAddress = first.from
  observe(deps, sipaAddress, patch)
  return first.blockNumber
}

const NO_EVENT_INTENT = "0x0"

function eventIntent(
  sipaEvent: SipaEvent,
  recipientCommitment: Fr,
): { deposit: boolean; intentHash: Buffer } {
  const deposit = keccak256(recipientCommitment.toBuffer())
  const carried = Buffer.from(sipaEvent.intentHash.slice(2).padStart(64, "0"), "hex")
  return carried.equals(deposit)
    ? { deposit: true, intentHash: deposit }
    : { deposit: false, intentHash: carried }
}

const typeOf = (intent: SipaDeposit["intent"]): SipaIntentName => intent ?? "deposit"

type IntentKind = "deposit" | "other"

const pinKey = (salt: string, kind: IntentKind) => `${salt.toLowerCase()}:${kind}`

const recordKinds = (record: SipaDeposit): IntentKind[] =>
  record.intent ? ["other"] : record.origin ? ["deposit"] : ["deposit", "other"]

const recordSeen = (record: SipaDeposit & { messageSecret: string }, keys: Set<string>) =>
  recordKinds(record).some((kind) => keys.has(pinKey(record.messageSecret, kind)))

async function eventKind(sipaEvent: SipaEvent, recipient: AztecAddress): Promise<IntentKind> {
  const commitment = await computeStealthRecipientHash(sipaEvent.sharedSecretSalt, recipient)
  return eventIntent(sipaEvent, commitment).deposit ? "deposit" : "other"
}

type DueScan = Awaited<ReturnType<typeof finishEvent>>[number]

interface SyncRunContext {
  head: bigint
  now: number
  feeFor: (intent: TypedIntent, row: SipaRow, record?: SipaDeposit | null) => Promise<bigint>
  registrationImplementation: () => Promise<EthAddress>
  addPasskeyImplementations: () => Promise<EthAddress[]>
  vouchedClone: (
    clone: Address,
  ) => Promise<{ intent: SipaDeposit["intent"]; generation: SipaGeneration } | null>
  cloneImplementation: (clone: Address) => Promise<EthAddress | undefined>
  txAmountCap: (row: SipaRow) => Promise<bigint>
  fundingTokens: SipaFundingToken[]
  record: (write: () => void) => void
  pending: { sweep: SIPAPendingSweep; l2Token: string }[]
  incomplete: () => void
  retryFrom: Map<string, bigint>
  l2Head: () => Promise<number>
}

export function passClient(client: PublicClient): PublicClient {
  const blocks = new Map<bigint, ReturnType<PublicClient["getBlock"]>>()
  return {
    ...client,
    getBlock: ((args) => {
      if (args?.blockNumber === undefined || args.includeTransactions) return client.getBlock(args)
      const key = args.blockNumber
      const cached = blocks.get(key)
      if (cached) return cached
      const pending = client.getBlock(args)
      blocks.set(key, pending)
      pending.catch(() => {
        if (blocks.get(key) === pending) blocks.delete(key)
      })
      return pending
    }) as PublicClient["getBlock"],
  }
}

interface RowEvent {
  event: SipaEvent
  l2Token: string
}

async function readRowEvents(deps: PassDeps): Promise<RowEvent[]> {
  const l2Tokens = [...new Set(deps.rows.map((row) => row.l2Token.toLowerCase()))]
  const perToken = await Promise.all(
    l2Tokens.map((l2Token) =>
      fetchSipaEvents(deps.wallet, AztecAddress.fromStringUnsafe(l2Token), deps.recipient),
    ),
  )
  const seen = new Set<string>()
  const tagged = perToken.flatMap((events, i) =>
    events.map((event) => ({ event, l2Token: l2Tokens[i]! })),
  )
  return tagged.filter(({ event }) => {
    const key = `${event.sharedSecretSalt
      .toString()
      .toLowerCase()}:${event.intentHash.toLowerCase()}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

async function prefetchSweepReads(deps: PassDeps, due: readonly DueScan[]): Promise<void> {
  await Promise.all(
    due.flatMap((scan) => {
      const claimed = new Set(scan.record?.claimedInboxIndexes ?? [])
      const firstFunding = scan.observed.inflows?.[0]?.blockNumber
      const stored = deps.store.get(scan.sipaAddress) ?? scan.record
      const priced = sweepsOf(scan).length === 0 && !stored?.direct
      return [
        ...(priced
          ? sipaIntentRows(deps.rows, scan.intent).flatMap((row) => [
              bestEffort("unknown", scan.run.feeFor(sipaRecordIntent(scan.intent), row, stored)),
              bestEffort("unknown", scan.run.txAmountCap(row)),
            ])
          : []),
        ...(firstFunding === undefined
          ? []
          : [bestEffort("unknown", readBlockTimeMs(deps.publicClient, firstFunding))]),
        ...sweepsOf(scan)
          .filter((s) => !claimed.has(s.index.toString()))
          .map((sweep) =>
            bestEffort("unknown", readBlockTimeMs(deps.publicClient, sweep.blockNumber)),
          ),
      ]
    }),
  )
}

type PassSweep = Omit<ObservedSweep, "portal" | "blockHash"> & {
  portal?: Address
  blockHash?: Hex
  funding?: { token: Address; gross: bigint }
}

function sweepsOf(scan: DueScan): PassSweep[] {
  const sweeps: PassSweep[] = [...scan.observed.sweeps]
  for (const pending of scan.record?.pendingSweeps ?? []) {
    if (sweeps.some((s) => s.index.toString() === pending.inboxIndex)) continue
    if (BigInt(pending.blockNumber) >= scan.fromBlock) continue
    sweeps.push({
      index: BigInt(pending.inboxIndex),
      amount: BigInt(pending.amount),
      messageKey: pending.messageKey,
      blockNumber: BigInt(pending.blockNumber),
      txHash: pending.sweepTxHash,
      ...(pending.portal ? { portal: pending.portal } : {}),
      ...(pending.grossAmount && pending.fundingToken
        ? { funding: { token: pending.fundingToken, gross: BigInt(pending.grossAmount) } }
        : {}),
    })
  }
  return sweeps.sort((a, b) =>
    a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : 0,
  )
}

async function planEvent(
  deps: PassDeps,
  sipaEvent: SipaEvent,
  depositImplementation: EthAddress,
  run: SyncRunContext,
  local?: Address,
) {
  const { tuple } = deps
  const sharedSecretSalt = sipaEvent.sharedSecretSalt
  const recipientCommitment = await computeStealthRecipientHash(sharedSecretSalt, deps.recipient)
  const recoveryAddress = deriveRecoveryAddress(deps.stealthPublicKey, sharedSecretSalt)
  const fromEvent =
    sipaEvent.intentHash === NO_EVENT_INTENT ? null : eventIntent(sipaEvent, recipientCommitment)
  const accountProtocol = tuple.sipaRecoveryProtocol === "account"
  if (accountProtocol && !tuple.accountFactory)
    throw new WalletError("config.invalid", "the manifest lacks the account factory")
  if (accountProtocol && !tuple.forwardingTable)
    throw new WalletError("config.invalid", "the manifest lacks the forwarding table")
  const recoveryCommitment = accountProtocol
    ? deriveRecoveryCommitment(sharedSecretSalt, EthAddress.fromString(deps.recoveryAccount))
    : undefined
  const [current, ...prior] = sipaGenerations(tuple)
  const predict = (
    implementation: EthAddress,
    type: SipaIntentName,
    generation: SipaGeneration = current!,
  ) => {
    const factory = sipaFactoryFor(generation, type)
    if (!fromEvent || !factory) return undefined
    const inputs = {
      sipaFactory: EthAddress.fromString(factory),
      implementation,
      intentHash: fromEvent.intentHash,
      resweepable: sipaEvent.resweepable,
    }
    const rollupVersion = BigInt(tuple.rollupVersion)
    if (!accountProtocol)
      return computeLegacySIPAAddress({ ...inputs, rollupVersion, recoveryAddress })
    if (!generation.forwardingTable) return undefined
    if (!generation.sipaFactory) {
      return computeSIPAAddress({ ...inputs, recoveryCommitment: recoveryCommitment! })
    }
    return computeIntentSIPAAddress({
      ...inputs,
      rollupVersion,
      recoveryCommitment: recoveryCommitment!,
      forwardingTable: EthAddress.fromString(generation.forwardingTable),
    })
  }
  const originFor = (
    implementation: EthAddress,
    type: SipaIntentName,
    generation: SipaGeneration = current!,
    clone: { intentHash: Hex; resweepable: boolean } = {
      intentHash: sipaEvent.intentHash,
      resweepable: sipaEvent.resweepable,
    },
  ): SipaDeposit["origin"] => {
    const common = {
      sipaFactory: sipaFactoryFor(generation, type)! as Address,
      implementation: implementation.toString() as Address,
      intentHash: clone.intentHash,
      resweepable: clone.resweepable,
    }
    if (!accountProtocol) {
      return {
        ...common,
        protocol: "legacy-eoa",
        rollupVersion: tuple.rollupVersion,
        recoveryAddress: recoveryAddress.toString() as Address,
      }
    }
    const recovery = {
      accountFactory: tuple.accountFactory! as Address,
      forwardingTable: generation.forwardingTable! as Address,
      recoveryAccount: deps.recoveryAccount,
      recoveryCommitment: recoveryCommitment!.toString() as Hex,
    }
    return generation.sipaFactory
      ? { ...common, ...recovery, protocol: "account", rollupVersion: tuple.rollupVersion }
      : { ...common, ...recovery, protocol: "factory" }
  }
  const originOf = (address: Address): SipaDeposit["origin"] => {
    for (const generation of sipaGenerations(tuple))
      for (const [type, listed] of [
        ["deposit", generation.depositSIPAImplementation],
        ["registration", generation.registrationSIPAImplementation],
      ] as const) {
        if (!listed) continue
        const implementation = EthAddress.fromString(listed)
        const derived = predict(implementation, type, generation)?.toString()
        if (derived?.toLowerCase() === address.toLowerCase())
          return originFor(implementation, type, generation)
      }
    return undefined
  }
  const pinned = local ? deps.store.get(local) : null
  const recheck = maybeMisfiled(pinned)
  const resolving = !!fromEvent && !fromEvent.deposit && (!pinned?.intent || recheck)
  const guess = resolving ? "registration" : pinned?.intent
  const candidate = (implementation: EthAddress): AddPasskeyCandidate | undefined => {
    const address = predict(implementation, "add-passkey")?.toString() as Address | undefined
    return address && { implementation, address }
  }
  const addPasskeyImplementation = async () => {
    const recorded = pinned?.origin?.implementation
    if (recorded) return EthAddress.fromString(recorded)
    const deployed = local ? await run.cloneImplementation(local) : undefined
    if (deployed) return deployed
    const blessed = await run.addPasskeyImplementations()
    const found = blessed.find(
      (impl) => candidate(impl)?.address.toLowerCase() === local?.toLowerCase(),
    )
    if (!found)
      throw new WalletError(
        "scan.incomplete",
        `no blessed add-passkey implementation derives ${local}`,
      )
    return found
  }
  const implementation =
    guess === "registration"
      ? await run.registrationImplementation()
      : guess === "add-passkey"
      ? await addPasskeyImplementation()
      : depositImplementation
  const predicted = predict(implementation, typeOf(guess))
  const primary = local ?? (predicted?.toString() as Address | undefined)
  if (!primary) throw new WalletError("invariant", "a SIPA event with no address")
  const taken = new Set([primary.toLowerCase()])
  const addPasskeyCandidates: AddPasskeyCandidate[] = []
  let candidatesKnown = true
  if (resolving) {
    const blessed = await bestEffort("scan.incomplete", run.addPasskeyImplementations())
    if (!blessed) {
      candidatesKnown = false
      run.incomplete()
    }
    for (const impl of blessed ?? []) {
      const found = candidate(impl)
      if (!found || taken.has(found.address.toLowerCase())) continue
      taken.add(found.address.toLowerCase())
      addPasskeyCandidates.push(found)
    }
  }
  const generationCandidates: GenerationCandidate[] = []
  if (fromEvent && guess !== "add-passkey") {
    for (const generation of prior) {
      const implementation =
        guess === "registration"
          ? generation.registrationSIPAImplementation
          : generation.depositSIPAImplementation
      if (!implementation) continue
      const address = predict(
        EthAddress.fromString(implementation),
        typeOf(guess),
        generation,
      )?.toString() as Address | undefined
      if (!address || taken.has(address.toLowerCase()) || deps.store.get(address)) continue
      taken.add(address.toLowerCase())
      generationCandidates.push({
        generation,
        implementation: EthAddress.fromString(implementation),
        address,
      })
    }
  }
  return {
    deps,
    sipaEvent,
    depositImplementation,
    local,
    sharedSecretSalt,
    recipientCommitment,
    recoveryAddress,
    fromEvent,
    accountProtocol,
    recoveryCommitment,
    predict,
    originFor,
    originOf,
    pinned,
    recheck,
    addPasskeyCandidates,
    generationCandidates,
    candidatesKnown,
    guess,
    implementation,
    predicted,
    owner: deps.store.get(primary),
    addresses: [
      primary,
      ...addPasskeyCandidates.map((c) => c.address),
      ...generationCandidates.map((c) => c.address),
    ],
  }
}

type PlannedEvent = Awaited<ReturnType<typeof planEvent>>

interface AddPasskeyCandidate {
  implementation: EthAddress
  address: Address
}

interface GenerationCandidate extends AddPasskeyCandidate {
  generation: SipaGeneration
}

type SweptClone = AddPasskeyCandidate & {
  intent: SipaDeposit["intent"]
  generation?: SipaGeneration
}

function inUse(observed: ObservedSipa | undefined): boolean {
  if (!observed) return false
  if (observed.sweeps.length || observed.outflows.length || observed.inflows?.length) return true
  return [...observed.balances.values()].some((balance) => balance > 0n)
}

async function finishEvent(
  plan: PlannedEvent,
  observed: Map<string, ObservedSipa>,
  window: { fromBlock: bigint; backfilled: boolean; complete: boolean },
  result: SipaScanResult,
  run: SyncRunContext,
) {
  const { deps, depositImplementation, local, sharedSecretSalt, recipientCommitment } = plan
  const { recoveryAddress, fromEvent, accountProtocol, predict, originFor, originOf, pinned } = plan
  const { recheck, addPasskeyCandidates, guess } = plan
  let intent = pinned?.intent
  let misfiled: Address | undefined
  const swept = (address: Address) => !!observed.get(address.toLowerCase())?.sweeps.length
  const sweptAddPasskeys = addPasskeyCandidates.filter((c) => swept(c.address))
  const addPasskey = sweptAddPasskeys[0]
  const sweptClones: SweptClone[] = sweptAddPasskeys.map((c) => ({
    ...c,
    intent: "add-passkey" as const,
  }))
  if (fromEvent && !fromEvent.deposit && (!intent || recheck)) {
    const clone = sweptClones[0]
    const holdsStray = !!clone && recheck && !isUnfundedSipaDeposit(pinned!)
    if (!holdsStray) {
      const resolved = clone?.intent ?? "registration"
      if (recheck && resolved !== intent) misfiled = local
      intent = resolved
    }
  }
  const movedClones: SweptClone[] =
    intent === guess
      ? plan.generationCandidates
          .filter((c) => inUse(observed.get(c.address.toLowerCase())))
          .map((c) => ({ ...c, intent }))
      : []
  const implementation =
    intent === guess
      ? plan.implementation
      : intent === "registration"
      ? await run.registrationImplementation()
      : intent === "add-passkey"
      ? addPasskey!.implementation
      : depositImplementation
  const predicted = intent === guess ? plan.predicted : predict(implementation, typeOf(intent))
  const sipaAddress = (misfiled ? undefined : local) ?? (predicted?.toString() as Address)
  const origin =
    predicted?.toString().toLowerCase() === sipaAddress.toLowerCase()
      ? originFor(implementation, typeOf(intent))
      : pinned?.origin
      ? undefined
      : originOf(sipaAddress)
  result.discovered += 1

  const fallback: Omit<SipaDepositFields, "sipaAddress" | "phase"> = {
    recipientL2Address: deps.recipient.toString(),
    messageSecret: sharedSecretSalt.toString(),
    recipientHash: recipientCommitment.toString(),
    recoveryAddress: accountProtocol ? "" : recoveryAddress.toString(),
    origin,
    l1ChainId: deps.l1ChainId,
    networkId: deps.networkId,
    amountAtomic: "0",
    tokenSymbol: sipaDefaultRow(deps.tuple, deps.rows, intent).token.symbol,
    startTime: deps.now(),
    tokenAddress: sipaDefaultRow(deps.tuple, deps.rows, intent).token.address,
    ...(intent ? { intent } : {}),
  }
  const file = (address: Address, fields: typeof fallback) =>
    deps.store.apply(address, {
      type: "discovered",
      fields: { ...fields, sipaAddress: address, phase: "broadcast", replayed: true },
    })
  const existing = deps.store.get(sipaAddress)
  const discovered = !existing
  file(sipaAddress, fallback)

  if (misfiled) deps.store.apply(misfiled, { type: "misfiled" })
  const recipientKey = deps.recipient.toString().toLowerCase()
  const plannedOnItsOwn = (record: SipaDeposit | null | undefined) =>
    !!record?.messageSecret && record.recipientL2Address?.toLowerCase() === recipientKey
  const others = [...sweptClones, ...movedClones].filter(
    (c) => c.address.toLowerCase() !== sipaAddress.toLowerCase(),
  )
  const extras = (
    await Promise.all(
      others.map(async (clone) => ({ clone, before: await recordAnywhere(deps, clone.address) })),
    )
  ).filter(
    ({ before }) =>
      !before ||
      (!before.messageSecret && before.recipientL2Address?.toLowerCase() === recipientKey),
  )
  const cloneFields = (clone: SweptClone): typeof fallback => ({
    ...fallback,
    origin: originFor(clone.implementation, typeOf(clone.intent), clone.generation),
    ...(clone.intent ? { intent: clone.intent } : {}),
  })
  for (const { clone } of extras) file(clone.address, cloneFields(clone))

  if (isInFlight(existing, run.now)) result.active += 1
  for (const { before } of extras) if (isInFlight(before, run.now)) result.active += 1
  const scanOf = (
    address: Address,
    own: {
      fallback: typeof fallback
      intent: typeof intent
      implementation: EthAddress
      discovered: boolean
    },
  ) => {
    const record = deps.store.get(address)
    return {
      deps,
      result,
      run,
      sipaAddress: address,
      fallback: own.fallback,
      record,
      phase: record?.phase ?? "broadcast",
      intent: own.intent,
      implementation: own.implementation,
      discovered: own.discovered,
      observed: observed.get(address.toLowerCase())!,
      fromBlock: window.fromBlock,
      backfilled: window.backfilled,
      complete: window.backfilled ? window.complete : !!record?.observedFrom,
    }
  }
  return [
    ...(misfiled && plannedOnItsOwn(existing)
      ? []
      : [scanOf(sipaAddress, { fallback, intent, implementation, discovered })]),
    ...extras.map(({ clone, before }) =>
      scanOf(clone.address, {
        fallback: cloneFields(clone),
        intent: clone.intent,
        implementation: clone.implementation,
        discovered: !before,
      }),
    ),
  ]
}

async function scanOne(due: DueScan): Promise<void> {
  const { deps, result, run, sipaAddress, fallback, record, phase } = due
  const { intent, observed } = due
  const discovered =
    due.discovered || !!(record?.replayed && record.direct && !record.sweeps?.length)

  const fundingBlock =
    record?.fundingFromAddress || !observed.inflows
      ? undefined
      : attributeFunding(deps, sipaAddress, run, observed.inflows)
  const sweeps = sweepsOf(due)

  const sweepFee = async (row: SipaRow): Promise<string | undefined> => {
    const stored = deps.store.get(sipaAddress) ?? record
    if (stored?.direct) return "0"
    const [read] = await Promise.allSettled([run.feeFor(sipaRecordIntent(intent), row, stored)])
    if (read.status !== "fulfilled") {
      run.incomplete()
      return undefined
    }
    return bigMax(read.value, BigInt(stored?.registrationFee ?? 0)).toString()
  }
  const feeBreakdown = async (row: SipaRow): Promise<Partial<SipaDeposit>> => {
    const stored = deps.store.get(sipaAddress) ?? record
    if (stored?.fee != null) return {}
    const fee = await sweepFee(row)
    return fee === undefined ? {} : { fee }
  }

  const repriceIfUnpriced = async () => {
    const stored = deps.store.get(sipaAddress) ?? record
    if (!stored || stored.fee != null) return
    const patch = await feeBreakdown(pricedRow(deps, stored, intent))
    if (Object.keys(patch).length === 0) return
    observe(deps, sipaAddress, patch)
  }

  const settledPhase = (deps.store.get(sipaAddress) ?? record)?.phase
  if (settledPhase === "claimed" || settledPhase === "pendingClaim") await repriceIfUnpriced()

  const datedBy = fundingBlock ?? (discovered ? sweeps[0]?.blockNumber : undefined)
  const startTime =
    datedBy === undefined ? undefined : await readBlockTimeMs(deps.publicClient, datedBy)
  if (startTime !== undefined) observe(deps, sipaAddress, { startTime })

  const rows = sipaIntentRows(deps.rows, intent)
  const held = heldBalance(observed.balances, rows).toString()
  observe(deps, sipaAddress, {
    heldBalance: held,
    heldBalances: heldByToken(observed.balances, rows),
  })

  if (sweeps.length === 0 && (deps.store.get(sipaAddress) ?? record)?.direct) {
    observe(deps, sipaAddress, covered(due))
    return
  }

  if (sweeps.length === 0) {
    const factoryIntent = sipaRecordIntent(intent)
    const intentRows = sipaIntentRows(deps.rows, intent)
    const priceable = intentRows.length > 0
    const rows = priceable ? intentRows : deps.rows
    const terms = priceable
      ? await Promise.allSettled(
          rows.map(async (row) => {
            const [fee, cap] = await Promise.all([
              run.feeFor(factoryIntent, row, deps.store.get(sipaAddress) ?? record),
              run.txAmountCap(row),
            ])
            return { row, fee, cap }
          }),
        )
      : []
    const pricedRows = new Set(rows.filter((_, i) => terms[i]?.status === "fulfilled"))
    const answer =
      intent === "registration" ? deps.registrationScheduleFor?.(sipaAddress) : undefined
    const unsweepable = answer === "unsweepable"
    const schedule = answer === "unsweepable" ? undefined : answer
    const accepted = (balance: bigint) =>
      !unsweepable && (!schedule || balance >= registrationFloor(schedule))
    const registrationFee = BigInt(record?.registrationFee ?? 0)
    const routes = rows.flatMap((row, i) => {
      const read = terms[i]
      const fee = bigMax(read?.status === "fulfilled" ? read.value.fee : 0n, registrationFee)
      const txAmountCap = read?.status === "fulfilled" ? read.value.cap : 0n
      return sipaRowSweepTokens(row).map((token) => ({
        token,
        settlesIn: row.token,
        fee,
        txAmountCap,
      }))
    })
    const {
      token: fundedWith,
      status: funding,
      sweepableTokens,
    } = await readSipaFunding(deps.publicClient, {
      sipa: sipaAddress,
      routes,
      accepted,
      decided: schedule !== null,
      balances: observed.balances,
    })
    const fundedRow = sipaRowByFunding(rows, fundedWith.address)
    const priced = !!fundedRow && pricedRows.has(fundedRow)
    const undecided = !priced || schedule === null
    const before = deps.store.get(sipaAddress) ?? record
    const fundedFee = priced
      ? routes.find((r) => r.token === fundedWith)!.fee.toString()
      : undefined
    const funded = {
      ...(funding.balance > 0n && startTime === undefined && before && isUnfundedSipaDeposit(before)
        ? { startTime: run.now }
        : {}),
      amountAtomic: funding.balance.toString(),
      fee: feeOnRow(deps, before, intent, fundedRow, fundedFee),
      tokenAddress: fundedWith.address,
      rowToken:
        fundedRow && fundedRow.token.address !== fundedWith.address
          ? fundedRow.token.address
          : undefined,
      tokenSymbol: fundedWith.symbol,
      tokenDecimals: fundedWith.decimals,
      fundingTokenSymbol: fundedWith.symbol,
    }
    const scanned = covered(due)
    const paidAgain = funding.balance > 0n && !!before && claimedBefore(before)
    const paidAt = paidAgain ? await latestInflowTime(deps.publicClient, observed) : undefined
    const reopened = paidAgain
      ? {
          startTime: paidAt ?? run.now,
          endTime: undefined,
          netAmount: undefined,
          sweepTxHash: undefined,
        }
      : {}
    const resweepable = (before?.origin ?? fallback.origin)?.resweepable !== false
    if (unsweepable && funding.balance > 0n) {
      observe(deps, sipaAddress, { phase: "recoverable", ...funded, ...scanned, ...reopened })
      result.recoverable += 1
    } else if (undecided && funding.balance > 0n) {
      run.incomplete()
      observe(deps, sipaAddress, { phase, ...funded, ...scanned })
    } else if (funding.balance > 0n && (!funding.sweepable || (paidAgain && !resweepable))) {
      observe(deps, sipaAddress, { phase: "recoverable", ...funded, ...scanned, ...reopened })
      result.recoverable += 1
    } else if (paidAgain) {
      const held = () => {
        if (scanned.rescanFrom) observe(deps, sipaAddress, { rescanFrom: scanned.rescanFrom })
      }
      if (deps.republishes === false) return held()
      const sinceBlock = await republishFrom(run)
      if (sinceBlock === undefined) return held()
      observe(deps, sipaAddress, { phase: "sweeping", ...funded, ...scanned, ...reopened })
      deps.store.apply(sipaAddress, { type: "republishDue", at: run.now })
      deps.store.apply(sipaAddress, { type: "broadcastRepublish", sinceBlock, at: run.now })
    } else if (funding.balance > 0n) {
      observe(deps, sipaAddress, { phase: "sweeping", ...funded, ...scanned })
      await republishIfOverdue(deps, run, sipaAddress, sweepableTokens)
    } else {
      const stored = deps.store.get(sipaAddress) ?? record
      const swept =
        !!stored?.sweepTxHash || !!stored?.inboxIndex || !!stored?.claimedInboxIndexes?.length
      const eth = swept
        ? 0n
        : observed.balances.get(NATIVE_ETH.address) ??
          (await deps.publicClient.getBalance({ address: sipaAddress }))
      if (eth > 0n) {
        observe(deps, sipaAddress, {
          phase: "recoverable",
          amountAtomic: eth.toString(),
          fee: undefined,
          netAmount: undefined,
          tokenAddress: NATIVE_ETH.address,
          rowToken: undefined,
          tokenSymbol: NATIVE_ETH.symbol,
          tokenDecimals: NATIVE_ETH.decimals,
          ...scanned,
        })
        result.recoverable += 1
        return
      }
      const recovery = observed.recoveries.at(-1)
      if (recovery) {
        observe(deps, sipaAddress, {
          phase: "recovered",
          recoveryTxHash: recovery.txHash,
          ...scanned,
        })
        return
      }
      const latest = deps.store.get(sipaAddress)
      const current = latest?.phase ?? phase
      const healed = current === "recoverable" && !latest?.claimedInboxIndexes?.length
      observe(deps, sipaAddress, { phase: healed ? "recovered" : current, ...scanned })
    }
    return
  }

  const pending: SIPAPendingSweep[] = []
  const claimedIndexes = new Set(record?.claimedInboxIndexes ?? [])

  for (const sweep of sweeps) {
    const indexKey = sweep.index.toString()
    const claimed = claimedIndexes.has(indexKey)
    if (claimed && deps.store.get(sipaAddress)?.sweeps?.some((s) => s.inboxIndex === indexKey)) {
      await repriceIfUnpriced()
      continue
    }

    const sweptAt = await readBlockTimeMs(deps.publicClient, sweep.blockNumber)
    const row = sipaSweepRow(deps.tuple, deps.rows, sweep, intent)
    const tokens = [row.token, ...row.swapped]
    const saved = sweep.funding
    const savedToken = saved
      ? tokens.find((t) => t.address.toLowerCase() === saved.token.toLowerCase())
      : undefined
    const found =
      sweptFunding(observed.outflows, sweep.txHash, tokens) ??
      (savedToken ? { token: savedToken, gross: saved!.gross } : undefined)
    const swept = tokens.length === 1 ? { token: row.token, gross: found?.gross } : found
    const before = deps.store.get(sipaAddress) ?? record
    if (
      intent === "registration" &&
      before?.registrationFee === undefined &&
      !before?.sweeps?.length &&
      sweep === sweeps[0] &&
      swept?.gross !== undefined &&
      swept.gross >= sweep.amount &&
      swept.token.address.toLowerCase() === row.token.address.toLowerCase()
    )
      observe(deps, sipaAddress, { registrationFee: (swept.gross - sweep.amount).toString() })
    const stored = deps.store.get(sipaAddress) ?? record
    const fee =
      stored?.inboxIndex === indexKey &&
      stored.fee != null &&
      pricedRow(deps, stored, intent) === row
        ? stored.fee
        : feeOnRow(deps, stored, intent, row, await sweepFee(row))

    if (claimed) {
      await repriceIfUnpriced()
      observe(deps, sipaAddress, {}, sipaLedgerEntry(row, toPending(sweep, swept, sweptAt, fee)))
      continue
    }

    const earlier = record?.pendingSweeps?.find(
      (s) => s.inboxIndex === indexKey && s.messageKey === sweep.messageKey,
    )
    const left = {
      ...earlier,
      ...toPending(sweep, swept, sweptAt, fee, discovered ? sweptAt : undefined),
    }
    pending.push(left)
    run.pending.push({ sweep: left, l2Token: row.l2Token })
    run.record(() =>
      observe(deps, sipaAddress, {
        phase: "pendingClaim",
        ...sipaSweepFields(sipaLedgerEntry(row, left)),
      }),
    )
    result.pendingSettlement += 1
  }

  run.record(() => observe(deps, sipaAddress, covered(due, pending)))
}

async function markSpent(
  deps: PassDeps,
  pending: readonly { sweep: SIPAPendingSweep; l2Token: string }[],
): Promise<void> {
  const byToken = new Map<string, SIPAPendingSweep[]>()
  for (const { sweep, l2Token } of pending) {
    const key = l2Token.toLowerCase()
    byToken.set(key, [...(byToken.get(key) ?? []), sweep])
  }
  const readConsumed =
    deps.readConsumed ??
    ((l2Token: AztecAddress, keys: readonly Hex[]) =>
      readSipaDepositsConsumed(
        deps.node,
        { l2Token, masterNullifierHidingKey: deps.masterNullifierHidingKey },
        keys,
      ))
  await Promise.all(
    [...byToken].map(async ([l2Token, sweeps]) => {
      const found = await bestEffort(
        "scan.incomplete",
        (async () =>
          readConsumed(
            AztecAddress.fromStringUnsafe(l2Token),
            sweeps.map((sweep) => sweep.messageKey),
          ))(),
      )
      found?.forEach((spent, i) => {
        if (spent) sweeps[i]!.spent = true
      })
    }),
  )
}

function toPending(
  sweep: PassSweep,
  swept: { token: SipaFundingToken; gross?: bigint } | undefined,
  sweptAt: number | undefined,
  fee: string | undefined,
  settledAt?: number,
): SIPAPendingSweep {
  return {
    inboxIndex: sweep.index.toString(),
    amount: sweep.amount.toString(),
    messageKey: sweep.messageKey,
    blockNumber: sweep.blockNumber.toString(),
    sweepTxHash: sweep.txHash,
    ...(sweep.portal ? { portal: sweep.portal } : {}),
    ...(swept ? { fundingToken: swept.token.address } : {}),
    ...(swept?.gross === undefined ? {} : { grossAmount: swept.gross.toString() }),
    ...(sweptAt === undefined ? {} : { sweptAt }),
    ...(fee === undefined ? {} : { fee }),
    ...(settledAt === undefined ? {} : { settledAt }),
  }
}

function fundingTokenOf(row: SipaRow, sweep: SIPAPendingSweep): SipaFundingToken | undefined {
  const token = sweep.fundingToken?.toLowerCase()
  return [row.token, ...row.swapped].find((t) => t.address.toLowerCase() === token)
}

export function sipaLedgerEntry(row: SipaRow, sweep: SIPAPendingSweep): SIPASweep {
  const funding = fundingTokenOf(row, sweep)
  return {
    inboxIndex: sweep.inboxIndex,
    sweepTxHash: sweep.sweepTxHash,
    netAmount: sweep.amount,
    messageKey: sweep.messageKey,
    ...sipaRowCredit(row),
    ...(sweep.fee === undefined ? {} : { fee: sweep.fee }),
    ...(sweep.sweptAt === undefined ? {} : { settledAt: sweep.sweptAt }),
    ...(funding
      ? { fundingTokenSymbol: funding.symbol, fundingTokenDecimals: funding.decimals }
      : {}),
    ...(sweep.grossAmount === undefined || !funding ? {} : { grossAmount: sweep.grossAmount }),
  }
}

function covered(due: DueScan, pending: SIPAPendingSweep[] = []): SipaObservation {
  const stored = due.deps.store.get(due.sipaAddress) ?? due.record
  const patch: SipaObservation = {}
  if (due.complete && (due.backfilled || !stored?.observedFrom))
    patch.observedFrom = due.run.head.toString()
  const retry = due.run.retryFrom.get(due.sipaAddress.toLowerCase())
  if (retry !== undefined) patch.rescanFrom = retry.toString()
  else if (stored?.rescanFrom) patch.rescanFrom = undefined
  const same = JSON.stringify(stored?.pendingSweeps ?? []) === JSON.stringify(pending)
  if (!same) patch.pendingSweeps = pending.length ? pending : undefined
  return patch
}

async function republishFrom(run: SyncRunContext): Promise<number | undefined> {
  const block = await bestEffort("unknown", run.l2Head())
  if (block === undefined) run.incomplete()
  return block === undefined ? undefined : block + 1
}

async function republishIfOverdue(
  deps: PassDeps,
  run: SyncRunContext,
  sipa: Address,
  sweepableTokens: readonly Address[],
) {
  const record = deps.store.get(sipa)
  if (deps.republishes === false || !record) return
  const missing = sweepableTokens.some((token) => uncovered(record, token, deps.tuple))
  if (!missing && run.now - record.startTime < SWEEP_OVERDUE_MS) return
  if (record.republishAskedAt && run.now - record.republishAskedAt < REPUBLISH_INTERVAL_MS) return
  const sinceBlock = await republishFrom(run)
  if (sinceBlock === undefined) return
  deps.store.apply(sipa, { type: "republishDue", at: run.now })
  deps.store.apply(sipa, { type: "broadcastRepublish", sinceBlock, at: run.now })
}

function uncovered(record: SipaDeposit, token: Address, tuple: OxideEnvTuple): boolean {
  const { broadcast, origin } = record
  return (
    broadcast?.state === "landed" &&
    !!broadcast.tokens &&
    !broadcast.tokens.includes(token.toLowerCase() as Address) &&
    !!origin &&
    origin.protocol !== "legacy-eoa" &&
    origin.forwardingTable.toLowerCase() === tuple.forwardingTable?.toLowerCase()
  )
}

async function latestInflowTime(
  publicClient: PublicClient,
  { inflows }: ObservedSipa,
): Promise<number | undefined> {
  const latest = inflows?.reduce<bigint | undefined>(
    (max, flow) => (max === undefined || flow.blockNumber > max ? flow.blockNumber : max),
    undefined,
  )
  return latest === undefined ? undefined : readBlockTimeMs(publicClient, latest)
}

function claimedBefore(
  record: Pick<SipaDeposit, "phase" | "endTime" | "inboxIndex" | "claimedInboxIndexes">,
): boolean {
  if (record.phase === "claimed") return true
  return (
    record.phase === "sweeping" &&
    !!record.endTime &&
    !!record.inboxIndex &&
    !!record.claimedInboxIndexes?.includes(record.inboxIndex)
  )
}

function heldBalance(balances: ReadonlyMap<string, bigint>, rows: readonly SipaRow[]): bigint {
  let best = { held: 0n, comparable: 0n }
  for (const row of rows) {
    for (const token of [row.token, ...row.swapped]) {
      const held = inRowUnits(balances.get(token.address.toLowerCase()) ?? 0n, token, row.token)
      const comparable = held * 10n ** BigInt(Math.max(36 - row.token.decimals, 0))
      if (comparable > best.comparable) best = { held, comparable }
    }
  }
  return best.held
}

function heldByToken(
  balances: ReadonlyMap<string, bigint>,
  rows: readonly SipaRow[],
): Record<string, string> {
  const held: Record<string, string> = {}
  for (const row of rows) {
    for (const token of [row.token, ...row.swapped]) {
      const key = token.address.toLowerCase()
      const balance =
        balances.get(key) ?? (isNativeEth(key) ? balances.get(NATIVE_ETH.address) : undefined) ?? 0n
      if (balance > 0n) held[key] = balance.toString()
    }
  }
  return held
}

function pricedRow(deps: PassDeps, stored: SipaDeposit, intent: SipaDeposit["intent"]): SipaRow {
  return (
    sipaRowByFunding(deps.rows, stored.tokenAddress) ??
    sipaDefaultRow(deps.tuple, deps.rows, intent)
  )
}

function feeOnRow(
  deps: PassDeps,
  stored: SipaDeposit | null,
  intent: SipaDeposit["intent"],
  row: SipaRow | undefined,
  fresh: string | undefined,
): string | undefined {
  if (fresh !== undefined) return fresh
  return stored?.fee != null && row && pricedRow(deps, stored, intent) === row
    ? stored.fee
    : undefined
}

function bigMax(a: bigint, b: bigint): bigint {
  return a > b ? a : b
}
