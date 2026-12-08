/**
 * Makes the account's pooled verified deposit addresses ready ahead of need: each one's
 * authorization, then the sweep broadcast of each witness L1 holds for it. Every step is a
 * background Operation of its own, and is saved on the record in the write that saves the
 * Operation's hash, so a page that stops at any await resumes at the next step and sends no step
 * twice.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { bestEffort } from "@obsidion/core/errors"
import {
  loadRecords,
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
  type Task,
  type VerifiedAuthorization,
  type VerifiedRoutes,
} from "@obsidion/front-core/headless"
import type { HeldWitness, ObsidionWallet, SentAuthorization } from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import { runBackgroundOperation, type RunSession } from "../../operations/operations"
import copy from "../../deposit/verifiedAddresses.copy"
import { inSipaPool, POOL_AFTER, SIPA_POOL_MAX_AGE_MS } from "./sipaAddresses"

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
  /**
   * When the pool's fill counts from, ms: the Session's open, or the end of the newest `issue`,
   * which writes the credential (`issuedSince`). Each new value runs the Task again.
   */
  since: ReadonlyStore<number>
}

type OperationState = OperationRecord["state"] | undefined

/** A step that will never land: its Operation failed, or is gone. */
const ended = (state: OperationState) => state === undefined || state === "failed"

/**
 * What `record`'s newest live authorization needs `verifiedAddresses` to do at `now`, if anything.
 * An address never authorized gets its first from `verifiedFill`.
 */
function nextStep(
  record: SipaDeposit,
  state: (operationId: string) => OperationState,
  now: number,
): { kind: "authorize" } | { kind: "witness"; authorization: VerifiedAuthorization } | undefined {
  const { authorizations } = record.verified!
  const newest = authorizations.filter((a) => a.deadline * 1000 > now).at(-1)
  if (!newest) return authorizations.length > 0 ? { kind: "authorize" } : undefined
  if (!newest.authorized)
    return ended(state(newest.operationId)) ? { kind: "authorize" } : undefined
  const jobs = [newest.log, newest.outbox]
  if (jobs.some((job) => job && !job.landed && !ended(state(job.operationId)))) return undefined
  return newest.outbox?.landed ? undefined : { kind: "witness", authorization: newest }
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
 * The Task that walks each pooled verified address through its steps, at open and on its cadence
 * while a step waits on the chain.
 */
export function verifiedAddresses(deps: VerifiedAddressesDeps): Task {
  const { session, store } = deps
  const { operations, page } = session

  /**
   * Marks every step whose Operation settled. A settled Operation fails only once a reorg drops
   * its tx, and its step is then owed again.
   */
  const settle = async (records: readonly SipaDeposit[], state: (id: string) => OperationState) => {
    for (const record of records) {
      const newest = record.verified?.authorizations.at(-1)
      const steps = newest ? [newest, newest.log, newest.outbox] : []
      for (const step of steps) {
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
        await settle(await loadRecords(store.view), state)
        const now = page.now()
        // A credential read that fails leaves the authorizations to a later run, and the witness
        // reads go on.
        let covered: Promise<number | undefined> | undefined
        const until = () => (covered ??= bestEffort("unknown", deps.authorizedUntil(now, signal)))
        const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
        const steps = (await loadRecords(store.view))
          .filter((r) => inSipaPool(r, account, set, oldestDay, "verified"))
          .map((record) => ({ record, next: nextStep(record, state, now) }))
        // Steps with no witness to read go first. Reads take turns between the addresses with no
        // broadcast landed, which lead, and those that wait for their Outbox witness, which can
        // take an epoch's proof or never come.
        const reading = steps.filter(({ next }) => next?.kind === "witness")
        const waits = ({ next }: (typeof steps)[number]) =>
          next?.kind === "witness" && next.authorization.log?.landed ? 1 : 0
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
        for (const { record, next } of order) {
          if (next?.kind === "authorize") {
            const deadline = await until()
            if (deadline === undefined) continue
            await authorizeStep(deps, sends, routes, record, deadline, signal)
            return true
          }
          if (next?.kind !== "witness" || reads === 0) continue
          reads--
          const { authorization } = next
          const held = await deps.witness(authorization.operationId).read(signal)
          if (held.kind === "none") continue
          const job = authorization[held.kind]
          if (job && (job.landed || !ended(state(job.operationId)))) continue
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
            (attempt) => sends.broadcast(record, routes, { sent, witness: held, notify }, attempt),
          )
          return true
        }
        return false
      }
      while (!signal.aborted && (await step()));
    },
  })
}

/**
 * The Task that derives the verified pool's fresh addresses and sends each its first
 * authorization. It runs when the Session opens and again as soon as an `issue` settles, never on a
 * hand-out, so no authorization tells when a deposit follows. Its run after an issue reads the
 * credential the issue wrote, which `readCredentialOnIssue` loads as the issue settles. A failed run
 * retries on its backoff; `verifiedAddresses` takes every later step.
 */
export function verifiedFill(deps: VerifiedFillDeps): Task {
  const { session, store } = deps
  const { page } = session
  return task("verifiedFill", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    after: POOL_AFTER,
    every: "once",
    on: { since: deps.since },
    backoff: BACKOFF,
    async run({ wallet, keys, since, signal }) {
      const routes = await deps.routes(signal)
      if (!routes) return
      // No address is derived while no credential covers an authorization.
      const deadline = await deps.authorizedUntil(page.now(), signal)
      if (deadline === undefined) return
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
    },
  })
}
