/**
 * Keeps the account's verified deposit addresses authorized where they need it: the ones
 * `selectVerifiedKept` names ahead of their deadline, and any other once it holds a balance no live
 * authorization admits. Each authorization is followed by the sweep broadcast of each witness L1
 * holds for it, sent again after each sweep while the authorization lasts. Every step is a
 * background Operation of its own, and is saved on the record in the write that saves the
 * Operation's hash, so a page that stops at any await resumes at the next step and sends no step
 * twice.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { bestEffort } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  derived,
  isAwaitingSweep,
  loadRecords,
  memoryStore,
  sipaPaymentIndex,
  sweptSince,
  task,
  verifiedSipaSet,
  WalletError,
  type Database,
  type OperationRecord,
  type Page,
  type QueryEntry,
  type ReadonlyStore,
  type Service,
  type SipaDeposit,
  type SipaDeposits,
  type SipaKeys,
  type Store,
  type Task,
  type VerifiedAuthorization,
  type VerifiedFillRun,
  type VerifiedRoutes,
} from "@obsidion/front-core/headless"
import type { HeldWitness, ObsidionWallet, SentAuthorization } from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runBackgroundOperation, type RunSession } from "../../operations/operations"
import copy from "../../deposit/verifiedAddresses.copy"
import {
  inSipaPool,
  newestVerifiedShown,
  onVerifiedSet,
  POOL_AFTER,
  SIPA_POOL_MAX_AGE_MS,
} from "./sipaAddresses"

const DAY_MS = 24 * 60 * 60_000

/** How often `verifiedAddresses` runs while a step waits on the chain, ms. */
const CADENCE_MS = 30_000

/** Both Tasks' retries of a failed run. */
const BACKOFF = { baseMs: CADENCE_MS, maxMs: 300_000 }

/** The witnesses one run reads at most: each read is a fixed handful of node and L1 calls. */
export const VERIFIED_WITNESS_READS = 2

/** A witness L1 holds. */
export type HeldProof = Exclude<HeldWitness, { kind: "none" }>

/** One send: `onTxHash` saves the step and must resolve before the node takes the tx. */
export interface VerifiedAttempt<A extends unknown[] = []> {
  operationId: string
  onTxHash(txHash: string, ...facts: A): Promise<void>
}

/** How the Task sends. Each resolves once its tx is mined. */
export interface VerifiedSends {
  /** `DepositAuth.authorize` of `record` until `deadline`; `onTxHash` takes the limit it names. */
  authorize(
    record: SipaDeposit,
    routes: VerifiedRoutes,
    deadline: number,
    attempt: VerifiedAttempt<[maxAmount: bigint]>,
  ): Promise<void>
  /** The sweep broadcast of `sent` with `witness`; `notify` tells the account the address. */
  broadcast(
    record: SipaDeposit,
    routes: VerifiedRoutes,
    step: { sent: SentAuthorization; witness: HeldProof; notify: boolean },
    attempt: VerifiedAttempt,
  ): Promise<void>
}

export interface VerifiedAddressesDeps {
  session: RunSession & { page: Pick<Page, "platform"> }
  /** The session's database: a step and its Operation's hash commit together. */
  db: Pick<Database, "write">
  store: Pick<SipaDeposits, "view" | "apply">
  wallet: Service<ObsidionWallet>
  keys: Service<SipaKeys>
  /** The deadline an authorization made at `now` gets; undefined while no credential covers it. */
  authorizedUntil(now: number, signal: AbortSignal): Promise<number | undefined>
  /** Under this many seconds from its deadline, a kept address is authorized again. */
  renewWithin: number
  /** The verified rail's routes; undefined while no bridge takes verified deposits. */
  routes(signal: AbortSignal): Promise<VerifiedRoutes | undefined>
  witness(authorization: string): Pick<QueryEntry<HeldWitness>, "read">
  sends(wallet: ObsidionWallet, keys: SipaKeys): VerifiedSends
  l1ChainId: number
}

/** What `verifiedFill` needs: the steps' own, the pool's fill, and when the fill counts from. */
export interface VerifiedFillDeps
  extends Pick<
    VerifiedAddressesDeps,
    "session" | "db" | "store" | "wallet" | "keys" | "authorizedUntil" | "routes" | "sends"
  > {
  /** Tops the verified pool up as it stood at `since`, ms: `SipaAddresses.fillVerified`. */
  fill(wallet: ObsidionWallet, keys: SipaKeys, since: number): Promise<void>
  /** When the fill counts from, ms: `VerifiedFillRequests`. Each new value runs the Task again. */
  since: ReadonlyStore<number>
  /** Where the Task writes its newest run: the Session's `verifiedFillRunStore`. */
  run: Store<VerifiedFillRun | undefined>
}

type OperationState = OperationRecord["state"] | undefined

/** A step that will never land: its Operation failed, or is gone. */
const ended = (state: OperationState) => state === undefined || state === "failed"

/**
 * The verified addresses kept authorized ahead of their deadline: the pool's, and the newest one
 * handed out. Any other is authorized only once it holds a balance no live authorization admits,
 * so the sponsored sends do not grow with every address ever shown.
 */
export function selectVerifiedKept(
  records: readonly SipaDeposit[],
  account: string,
  set: OxideEnvTuple,
  now: number,
): SipaDeposit[] {
  const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
  const mine = records.filter((r) => onVerifiedSet(r, account, set))
  const newestShown = newestVerifiedShown(records, account, set)
  const pooled = mine.filter((r) => inSipaPool(r, account, set, oldestDay, "verified"))
  return newestShown ? [...pooled, newestShown] : pooled
}

/**
 * The routes `record`'s steps take: `routes`, on the replaced factory for an address one derived.
 * Undefined for an address that is not `account`'s, or that no verified factory of the deployment
 * derived.
 */
function routesOf(
  record: SipaDeposit,
  account: string,
  routes: VerifiedRoutes,
): VerifiedRoutes | undefined {
  const onSet = (route: VerifiedRoutes) =>
    onVerifiedSet(record, account, verifiedSipaSet(route.bridge.tuple, route))
  const replaced = (routes.priorSipaGenerations ?? []).flatMap(({ depositSIPAFactory }) =>
    depositSIPAFactory ? [{ ...routes, sipaFactory: depositSIPAFactory }] : [],
  )
  return [routes, ...replaced].find(onSet)
}

interface StepRule {
  kept: boolean
  limit: bigint
  renewWithin: number
}

/** What sweeping `record`'s balance credits, raw units; undefined until the scan prices it. */
function sweepCredit(record: SipaDeposit): bigint | undefined {
  if (record.tokenDecimals === undefined || record.fee === undefined) return undefined
  return BigInt(record.amountAtomic) - BigInt(record.fee)
}

/**
 * Whether `record` needs a new authorization at `now`: a kept address with none live, or under
 * `renewWithin` seconds from the deadline of `authorized`, its newest, or any address holding a
 * balance that `authorized` does not admit and a new one, admitting `limit`, would. A kept address
 * never authorized gets its first from `verifiedFill`.
 */
function authorizationDue(
  record: SipaDeposit,
  authorized: VerifiedAuthorization | undefined,
  now: number,
  { kept, limit, renewWithin }: StepRule,
): boolean {
  const fresh = record.verified!.authorizations.length === 0
  if (kept && (authorized ? authorized.deadline - now / 1000 < renewWithin : !fresh)) return true
  // A new payment to a swept address keeps the claimed sweep's index on the record, yet what it
  // holds now has no sweep.
  if (!isAwaitingSweep({ ...record, inboxIndex: sipaPaymentIndex(record) })) return false
  if (!authorized) return true
  const admits = BigInt(authorized.maxAmount)
  const credit = sweepCredit(record)
  return admits < limit && credit !== undefined && admits < credit
}

/**
 * What `record` needs `verifiedAddresses` to do at `now`: a new authorization, a witness read for
 * its newest authorized one, or both. With both, the authorization goes first, and the witness is
 * read only when the authorization cannot be made.
 */
function nextStep(
  record: SipaDeposit,
  state: (operationId: string) => OperationState,
  now: number,
  rule: StepRule,
): {
  /** Set when one is due; `until` is the newest authorized deadline, Unix seconds. */
  authorize?: { until?: number }
  witness?: VerifiedAuthorization
} {
  const live = record.verified!.authorizations.filter((a) => a.deadline * 1000 > now)
  const newest = live.at(-1)
  if (newest && !newest.authorized && !ended(state(newest.operationId))) return {}
  const authorized = live.filter((a) => a.authorized).at(-1)
  const authorize = authorizationDue(record, authorized, now, rule)
    ? { until: authorized?.deadline }
    : undefined
  if (!authorized) return { authorize }
  const { log, outbox } = authorized
  if ([log, outbox].some((job) => job && !job.landed && !ended(state(job.operationId))))
    return { authorize }
  // A sweep executes the relayer's operation, so the next funding needs the broadcast again.
  return {
    authorize,
    witness: outbox?.landed && !sweptSince(record, outbox) ? undefined : authorized,
  }
}

/**
 * The authorization `authorization` of `record` as `DepositAuth` sent it, rebuilt from the record,
 * its Operation's hash and the rail's routes.
 */
export function sentAuthorization(
  record: SipaDeposit,
  authorization: VerifiedAuthorization,
  txHash: string,
  routes: VerifiedRoutes,
  l1ChainId: number,
): SentAuthorization {
  const { bridge } = routes
  return {
    authorization: {
      depositor: EthAddress.fromString(record.sipaAddress),
      recipientCommitment: Fr.fromHexString(record.recipientHash),
      maxAmount: BigInt(authorization.maxAmount),
      deadline: BigInt(authorization.deadline),
    },
    domain: {
      depositAuth: AztecAddress.fromStringUnsafe(bridge.verification.depositAuth),
      l1Portal: EthAddress.fromString(bridge.portal),
      l1ChainId: BigInt(l1ChainId),
      rollupVersion: BigInt(bridge.tuple.rollupVersion),
    },
    txHash: TxHash.fromString(txHash),
  }
}

/**
 * The sent authorization under the Operation `authorization`, for the witness Query to read L1
 * for. Rejects while no record or hash holds it.
 */
export async function findSentAuthorization(
  deps: Pick<VerifiedAddressesDeps, "store" | "session" | "routes" | "l1ChainId">,
  authorization: string,
  signal: AbortSignal,
): Promise<SentAuthorization> {
  const [records, operations, routes] = await Promise.all([
    loadRecords(deps.store.view),
    loadRecords(deps.session.operations.view),
    deps.routes(signal),
  ])
  const txHash = operations.find((r) => r.operationId === authorization)?.txHash
  for (const record of records) {
    const sent = record.verified?.authorizations.find((a) => a.operationId === authorization)
    if (sent && txHash && routes)
      return sentAuthorization(record, sent, txHash, routes, deps.l1ChainId)
  }
  throw new WalletError("invariant", `verifiedAddresses: ${authorization} was not sent`)
}

/** `items` from the `turn`th on, wrapping round. */
function rotated<T>(items: readonly T[], turn: number): T[] {
  const start = items.length ? turn % items.length : 0
  return [...items.slice(start), ...items.slice(0, start)]
}

/** The items of `groups` in turns: each group's first, then each one's second, and so on. */
function interleaved<T>(groups: readonly (readonly T[])[]): T[] {
  const items: T[] = []
  for (let i = 0; groups.some((group) => i < group.length); i++)
    for (const group of groups) if (i < group.length) items.push(group[i]!)
  return items
}

/** Sends one step as a background Operation, saving `event` and the hash in one write. */
function sendStep<A extends unknown[]>(
  { session, db, store }: Pick<VerifiedAddressesDeps, "session" | "db" | "store">,
  record: SipaDeposit,
  input: { prefix: string; flow: "authorize" | "deposit" },
  event: (operationId: string, ...facts: A) => Parameters<SipaDeposits["apply"]>[1],
  run: (attempt: VerifiedAttempt<A>) => Promise<void>,
): Promise<void> {
  const operationId = `${input.prefix}_${crypto.randomUUID()}`
  return runBackgroundOperation(
    session,
    flowCancelled(session.page.platform),
    { operationId, flow: input.flow, summary: copy.summary },
    () =>
      run({
        operationId,
        onTxHash: (txHash, ...facts) =>
          db.write(async (w) => {
            if (!(await store.apply(record.sipaAddress, event(operationId, ...facts), w)))
              throw new WalletError("invariant", `verifiedAddresses: ${operationId} refused`)
            await session.operations.apply(operationId, { type: "sent", txHash }, w)
          }),
      }),
  )
}

/**
 * Authorizes `record`, as `sendStep` sends, until the deadline read once its proving slot is
 * granted: a slot past a UTC midnight moves the deadline on. `checked`, the deadline the credential
 * covered when the step was chosen, stands when that read fails or covers none, as deadlines only
 * grow.
 */
function authorizeStep(
  deps: Pick<VerifiedAddressesDeps, "session" | "db" | "store" | "authorizedUntil">,
  sends: VerifiedSends,
  routes: VerifiedRoutes,
  record: SipaDeposit,
  checked: number,
  signal: AbortSignal,
): Promise<void> {
  let deadline = checked
  return sendStep(
    deps,
    record,
    { prefix: "authorize", flow: "authorize" },
    (operationId, maxAmount: bigint) => ({
      type: "verifiedAuthorizing",
      authorization: { operationId, deadline, maxAmount: maxAmount.toString() },
    }),
    async (attempt) => {
      const now = deps.session.page.now()
      deadline = (await bestEffort("unknown", deps.authorizedUntil(now, signal))) ?? checked
      return sends.authorize(record, routes, deadline, attempt)
    },
  )
}

/**
 * The Task that walks each verified address through its steps, at open and on its cadence while a
 * step waits on the chain.
 */
export function verifiedAddresses(deps: VerifiedAddressesDeps): Task {
  const { session, store } = deps
  const { operations, page } = session

  /**
   * Marks every step of a live authorization whose Operation settled. A settled Operation fails
   * only once a reorg drops its tx, and its step is then owed again.
   */
  const settle = async (
    records: readonly SipaDeposit[],
    state: (id: string) => OperationState,
    now: number,
  ) => {
    for (const record of records)
      for (const authorization of record.verified?.authorizations ?? []) {
        if (authorization.deadline * 1000 <= now) continue
        for (const step of [authorization, authorization.log, authorization.outbox]) {
          if (!step) continue
          const { operationId } = step
          const at = state(operationId)
          if (at === "settled")
            await store.apply(record.sipaAddress, { type: "verifiedSettled", operationId })
          else if (at === "failed")
            await store.apply(record.sipaAddress, { type: "verifiedDropped", operationId })
        }
      }
  }

  return task("verifiedAddresses", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    after: POOL_AFTER,
    every: CADENCE_MS,
    backoff: BACKOFF,
    async run({ wallet, keys, signal }) {
      const routes = await deps.routes(signal)
      if (!routes) return
      const set = verifiedSipaSet(routes.bridge.tuple, routes)
      const limit = BigInt(routes.bridge.verification.depositLimit)
      const account = keys.recipient.toString()
      const sends = deps.sends(wallet, keys)
      // Each cadence starts a group's reads one record on, so no read that never advances holds
      // the others back.
      const turn = Math.floor(page.now() / CADENCE_MS)
      let reads = VERIFIED_WITNESS_READS
      /** One step on one address. True when another may follow at once. */
      const step = async (): Promise<boolean> => {
        const ops = await loadRecords(operations.view)
        const state = (id: string) => ops.find((r) => r.operationId === id)?.state
        const now = page.now()
        await settle(await loadRecords(store.view), state, now)
        // A credential read that fails leaves the authorizations to a later run, and the witness
        // reads go on.
        let covered: Promise<number | undefined> | undefined
        const until = () => (covered ??= bestEffort("unknown", deps.authorizedUntil(now, signal)))
        const records = await loadRecords(store.view)
        const kept = new Set(selectVerifiedKept(records, account, set, now))
        const steps = records.flatMap((record) => {
          const own = routesOf(record, account, routes)
          if (!own) return []
          const rule = { kept: kept.has(record), limit, renewWithin: deps.renewWithin }
          return [{ record, own, next: nextStep(record, state, now, rule) }]
        })
        // Steps with no witness to read go first. Reads take turns between the addresses with no
        // broadcast landed, or swept since their last, which lead, and those that wait for their
        // Outbox witness, which can take an epoch's proof or never come.
        const reading = steps.filter(({ next }) => next.witness)
        const waits = ({ record, next }: (typeof steps)[number]) => {
          const log = next.witness?.log
          return log?.landed && !sweptSince(record, log) ? 1 : 0
        }
        const order = [
          ...steps.filter((s) => !reading.includes(s)),
          ...interleaved(
            [0, 1].map((group) =>
              rotated(
                reading.filter((s) => waits(s) === group),
                turn,
              ),
            ),
          ),
        ]
        for (const { record, own, next } of order) {
          if (next.authorize) {
            const deadline = await until()
            // One under the same deadline would admit no more than the newest; with none, the
            // witness read below still goes on.
            if (deadline !== undefined && (next.authorize.until ?? 0) < deadline) {
              await authorizeStep(deps, sends, own, record, deadline, signal)
              return true
            }
          }
          const authorization = next.witness
          if (!authorization || reads === 0) continue
          reads--
          const held = await deps.witness(authorization.operationId).read(signal)
          if (held.kind === "none") continue
          const job = authorization[held.kind]
          if (job && (job.landed ? !sweptSince(record, job) : !ended(state(job.operationId))))
            continue
          if (held.kind === "log" && authorization.outbox) continue
          const txHash = ops.find((r) => r.operationId === authorization.operationId)?.txHash
          if (!txHash)
            throw new WalletError("invariant", `verifiedAddresses: ${record.sipaAddress} no hash`)
          const sent = sentAuthorization(record, authorization, txHash, routes, deps.l1ChainId)
          // The first broadcast that lands tells the account the address; until one has, each does.
          const notify = !record.verified!.authorizations.some(
            (a) => a.log?.landed || a.outbox?.landed,
          )
          await sendStep(
            deps,
            record,
            { prefix: `broadcast_${held.kind}`, flow: "deposit" },
            (operationId) => ({
              type: "verifiedBroadcasting",
              authorization: authorization.operationId,
              witness: held.kind,
              operationId,
            }),
            (attempt) => sends.broadcast(record, own, { sent, witness: held, notify }, attempt),
          )
          return true
        }
        return false
      }
      while (!signal.aborted && (await step()));
    },
  })
}

/** What the deposit screen reads of the verified pool's fill, and how it asks for another address. */
export interface VerifiedFillRequests {
  /**
   * When the fill counts from, ms: the later of the newest issue and the newest request. An address
   * handed out before it gives up its place in the pool.
   */
  since: ReadonlyStore<number>
  /**
   * Prepares another address. Only a user's ask calls it, so a payment, or a view of the screen,
   * starts no authorization that could tie one address to the next.
   */
  request(): void
}

/** The fill's requests over `issued` (`issuedSince`). */
export function verifiedFillRequests(deps: {
  issued: ReadonlyStore<number>
  now(): number
}): VerifiedFillRequests {
  const requested = memoryStore<number | undefined>(undefined)
  const since = derived([deps.issued, requested], (issued, at) => Math.max(issued, at ?? issued))
  return {
    since,
    // Past a hand-out of this same ms, and past the `since` before it.
    request: () => requested.set(Math.max(deps.now(), since.get()) + 1),
  }
}

/**
 * The Task that derives the verified pool's fresh addresses and sends each its first
 * authorization. It runs when the Session opens, as soon as an `issue` settles, and once the user
 * asks for an address while none is left (`VerifiedFillRequests`). It never runs on a hand-out or a
 * payment. Its run after an issue reads the credential the issue wrote, which
 * `readCredentialOnIssue` loads as the issue settles. A failed run retries on its backoff;
 * `verifiedAddresses` takes every later step. The run it writes to `run` tells a waiting sheet
 * whether the run for the current `since` may still hand it an address.
 */
export function verifiedFill(deps: VerifiedFillDeps): Task {
  const { session, store, run: newest } = deps
  const { page } = session
  return task("verifiedFill", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    after: POOL_AFTER,
    every: "once",
    on: { since: deps.since },
    backoff: BACKOFF,
    async run({ wallet, keys, since, signal }) {
      const write = (state: VerifiedFillRun["state"]) => {
        if (!signal.aborted) newest.set({ since, state })
      }
      try {
        await fillPool(wallet, keys, since, signal, write)
      } catch (e) {
        // A waiting sheet waits on: the retry prepares its address.
        write("failed")
        throw e
      }
    },
  })

  async function fillPool(
    wallet: ObsidionWallet,
    keys: SipaKeys,
    since: number,
    signal: AbortSignal,
    write: (state: VerifiedFillRun["state"]) => void,
  ) {
    const done = () => write("done")
    const routes = await deps.routes(signal)
    if (!routes) return done()
    // No address is derived while no credential covers an authorization.
    const deadline = await deps.authorizedUntil(page.now(), signal)
    if (deadline === undefined) return done()
    write("running")
    // An address handed out since holds its place in the pool.
    await deps.fill(wallet, keys, since)
    const set = verifiedSipaSet(routes.bridge.tuple, routes)
    const account = keys.recipient.toString()
    const oldestDay = (page.now() - SIPA_POOL_MAX_AGE_MS) / DAY_MS
    const sends = deps.sends(wallet, keys)
    for (const record of await loadRecords(store.view)) {
      if (signal.aborted) return
      const fresh = record.verified?.authorizations.length === 0
      if (fresh && inSipaPool(record, account, set, oldestDay, "verified"))
        await authorizeStep(deps, sends, routes, record, deadline, signal)
    }
    done()
  }
}

declare module "@obsidion/front-core/headless" {
  interface SessionParts {
    /** The verified pool's fill: its requests and its newest run; null without a credential. */
    verifiedFill:
      | (VerifiedFillRequests & { run: ReadonlyStore<VerifiedFillRun | undefined> })
      | null
  }
}
