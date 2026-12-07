/**
 * Makes the account's pooled verified deposit addresses ready ahead of need: each one's
 * authorization, then the sweep broadcast of each witness L1 holds for it. A fresh address is
 * derived and authorized only when the Session opens and once an `issue` settles, never on a
 * hand-out, so no authorization tells when a deposit follows. Every step is a background Operation
 * of its own, and is saved on the record in the write that saves the Operation's hash, so a page
 * that stops at any await resumes at the next step and sends no step twice.
 */
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import {
  loadRecords,
  task,
  verifiedSipaSet,
  WalletError,
  type Database,
  type OperationRecord,
  type Page,
  type QueryEntry,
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
import {
  runBackgroundOperation,
  type OperationFlow,
  type RunSession,
} from "../../operations/operations"
import copy from "../../deposit/verifiedAddresses.copy"
import { inSipaPool, POOL_AFTER, SIPA_POOL_MAX_AGE_MS } from "./sipaAddresses"

const DAY_MS = 24 * 60 * 60_000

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
  /** Tops the verified pool up as it stood at `since`, ms: `SipaAddresses.fillVerified`. */
  fill(wallet: ObsidionWallet, keys: SipaKeys, since: number): Promise<void>
  /** The flow of the `issue` Operation, which writes the account's credential. */
  issueFlow: OperationFlow
  /** The verified rail's routes; undefined while no bridge takes verified deposits. */
  routes(signal: AbortSignal): Promise<VerifiedRoutes | undefined>
  witness(authorization: string): Pick<QueryEntry<HeldWitness>, "read">
  sends(wallet: ObsidionWallet, keys: SipaKeys): VerifiedSends
  l1ChainId: number
}

type OperationState = OperationRecord["state"] | undefined

/** A step that will never land: its Operation failed, or is gone. */
const ended = (state: OperationState) => state === undefined || state === "failed"

/**
 * What `record`'s newest live authorization needs this Task to do at `now`, if anything. A fresh
 * address, never authorized, gets its first only in a run `opened` names.
 */
function nextStep(
  record: SipaDeposit,
  state: (operationId: string) => OperationState,
  now: number,
  opened: boolean,
): { kind: "authorize" } | { kind: "witness"; authorization: VerifiedAuthorization } | undefined {
  const { authorizations } = record.verified!
  const newest = authorizations.filter((a) => a.deadline * 1000 > now).at(-1)
  if (!newest) return opened || authorizations.length > 0 ? { kind: "authorize" } : undefined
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

/**
 * The Task that walks each pooled verified address through its steps, at open and on its cadence
 * while a step waits on the chain. Its first run, and its first after an `issue` settles, also fill
 * the pool and authorize fresh addresses: no other run does, so none follows a hand-out.
 */
export function verifiedAddresses(deps: VerifiedAddressesDeps): Task {
  const { session, store, db } = deps
  const { operations, page } = session
  const cancelled = flowCancelled(page.platform)
  /** When the Session opened, ms. */
  const openedAt = page.now()
  /** The settled `issue` Operations the last finished run knew of; undefined until one finishes. */
  let issued: ReadonlySet<string> | undefined

  /** Marks every step whose Operation settled. */
  const settle = async (records: readonly SipaDeposit[], state: (id: string) => OperationState) => {
    for (const record of records) {
      const newest = record.verified?.authorizations.at(-1)
      const steps = newest ? [newest, newest.log, newest.outbox] : []
      for (const step of steps)
        if (step && state(step.operationId) === "settled")
          await store.apply(record.sipaAddress, {
            type: "verifiedSettled",
            operationId: step.operationId,
          })
    }
  }

  /** Runs one step as a background Operation, saving `event` and the hash in one write. */
  const send = <A extends unknown[]>(
    record: SipaDeposit,
    input: { prefix: string; flow: "authorize" | "deposit" },
    event: (operationId: string, ...facts: A) => Parameters<SipaDeposits["apply"]>[1],
    run: (attempt: VerifiedAttempt<A>) => Promise<void>,
  ) => {
    const operationId = `${input.prefix}_${crypto.randomUUID()}`
    return runBackgroundOperation(
      session,
      cancelled,
      { operationId, flow: input.flow, summary: copy.summary },
      () =>
        run({
          operationId,
          onTxHash: (txHash, ...facts) =>
            db.write(async (w) => {
              if (!(await store.apply(record.sipaAddress, event(operationId, ...facts), w)))
                throw new WalletError("invariant", `verifiedAddresses: ${operationId} refused`)
              await operations.apply(operationId, { type: "sent", txHash }, w)
            }),
        }),
    )
  }

  return task("verifiedAddresses", {
    needs: { wallet: deps.wallet, keys: deps.keys },
    after: POOL_AFTER,
    every: 30_000,
    backoff: { baseMs: 30_000, maxMs: 300_000 },
    async run({ wallet, keys, signal }) {
      const routes = await deps.routes(signal)
      if (!routes) return
      const set = verifiedSipaSet(routes.bridge.tuple, routes)
      const account = keys.recipient.toString()
      const sends = deps.sends(wallet, keys)
      const issues = (await loadRecords(operations.view)).filter(
        (r) => r.flow === deps.issueFlow && r.state === "settled",
      )
      // The run that opens the Session, or follows a new issue, fills and authorizes fresh addresses.
      const known = issued
      const opened = !known || issues.some((r) => !known.has(r.operationId))
      const since = Math.max(openedAt, ...issues.map((r) => r.endedAt ?? 0))
      // A failed fill still lets the steps run, then fails the run, so its retry fills.
      const filled =
        opened && (await deps.authorizedUntil(page.now(), signal)) !== undefined
          ? await Promise.allSettled([deps.fill(wallet, keys, since)])
          : []
      let reads = VERIFIED_WITNESS_READS
      /** One step on one address. True when another may follow at once. */
      const step = async (): Promise<boolean> => {
        const ops = await loadRecords(operations.view)
        const state = (id: string) => ops.find((r) => r.operationId === id)?.state
        await settle(await loadRecords(store.view), state)
        const now = page.now()
        const oldestDay = (now - SIPA_POOL_MAX_AGE_MS) / DAY_MS
        const steps = (await loadRecords(store.view))
          .filter((r) => inSipaPool(r, account, set, oldestDay, "verified"))
          .map((record) => ({ record, next: nextStep(record, state, now, opened) }))
        // A read serves an address with no broadcast landed before one that waits for its Outbox
        // witness, which can take an epoch's proof or never come.
        const waits = ({ next }: (typeof steps)[number]) =>
          next?.kind === "witness" && next.authorization.log?.landed ? 1 : 0
        for (const { record, next } of steps.sort((a, b) => waits(a) - waits(b))) {
          if (next?.kind === "authorize") {
            const deadline = await deps.authorizedUntil(now, signal)
            if (deadline === undefined) continue
            await send(
              record,
              { prefix: "authorize", flow: "authorize" },
              (operationId, maxAmount: bigint) => ({
                type: "verifiedAuthorizing",
                authorization: { operationId, deadline, maxAmount: maxAmount.toString() },
              }),
              (attempt) => sends.authorize(record, routes, deadline, attempt),
            )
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
          await send(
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
      for (const result of filled) if (result.status === "rejected") throw result.reason
      if (!signal.aborted) issued = new Set(issues.map((r) => r.operationId))
    },
  })
}
