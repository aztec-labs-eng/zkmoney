/**
 * Every user-started transaction runs through {@link runOperation}, as one record of its session's
 * `operations` store, and everything that says whether the tab may close reads it.
 */
import { bestEffort, TxInFlightError, WalletError, type ErrorCode } from "@obsidion/core/errors"
import type {
  OperationEvent,
  OperationKind,
  OperationRecord,
  Operations,
  Page,
  ReadonlyStore,
  Session,
} from "@obsidion/front-core/headless"

/** Named as the analytics `flow` prop, so events about an operation forward as they are. */
export type OperationFlow =
  | "send"
  | "withdraw"
  | "old-version-withdraw"
  | "deposit-refund"
  | "paylink-create"
  | "paylink-claim"
  | "paylink-claim-l1"
  | "paylink-reclaim"
  | "deposit"
  | "request"
  | "request-decline"
  | "request-report"
  | "request-link"
  | "pay-details"
  | "split"
  | "split-update"
  | "split-cancel"
  | "migration"
  | "migration-arrival"
  | "savings"
  | "backup-move"

/**
 * Whether the user stopped the flow before anything was sent, such as by closing the passkey
 * prompt. Each front passes its own test.
 */
export type FlowCancelled = (err: unknown) => boolean

/** The `WalletError` code an error carries, its own or its cause's: a deadline wraps its timeout. */
export function failureCodeOf(e: unknown): ErrorCode {
  if (e instanceof WalletError) return e.code
  return e instanceof Error && e.cause !== undefined ? failureCodeOf(e.cause) : "unknown"
}

/**
 * A failure a later try may get past: a read that timed out or could not answer, or a registration
 * publish that had not settled yet.
 */
export function retryableFailure(code: ErrorCode | undefined): boolean {
  return (
    code === "timeout" ||
    code === "paylink.voucherUnread" ||
    code === "paylink.tokenUnread" ||
    code === "registration.publishUnsettled"
  )
}

export type OperationInput = {
  operationId: string
  flow: OperationFlow
  summary: string
  /** The operation this one runs inside. */
  parent?: string
} & OperationKind

export interface OperationHandle {
  operationId: string
  /** Renames the operation once the flow has read what the summary names, e.g. a link's amount. */
  describe(summary: string): void
  /** Saves what the transfer's row shows: the operation is the transfer's record. */
  transfer(transfer: Extract<OperationEvent, { type: "transfer" }>["transfer"]): Promise<void>
  /**
   * Saves the hash before the node takes the tx, for a flow whose own record saved it already;
   * a flow with a record of its own saves both in one write instead.
   */
  sent(txHash: string): Promise<void>
  /**
   * The flow returns with its transaction sent but not yet included: the chain settles the record
   * instead of the flow. Only `runBurn` returns this way; other flows throw `TxInFlightError`.
   */
  leaveToChain(txHash: string | undefined): void
}

/** What the runner uses of a session: its operations, and the page's prover and clock. */
export type RunSession = Pick<Session, "operations"> & { page: Pick<Page, "prover" | "now"> }

/**
 * Run `run` as one user operation, behind the single-flight gate: it is `local` until it holds the
 * hash, and settles when `run` resolves. A failure before proving began, or a cancel, sent
 * nothing, so the record goes; a transfer's record stays failed, quietly, unless cancelled. A
 * `TxInFlightError` leaves it `sent` for the chain; any other failure is definite, and fails it
 * even once sent. The record begins ahead of the gate, so the bell lists the operation while a
 * background proof finishes first.
 */
export function runOperation<T>(
  session: RunSession,
  cancelled: FlowCancelled,
  input: OperationInput,
  run: (op: OperationHandle) => Promise<T>,
  txHashOf?: (result: T) => string | undefined,
  opts?: RunOptions,
): Promise<T> {
  const { operations, page } = session
  const begun = operations.begin(input)
  // Awaited inside the gate; this only keeps a failed write from reading as unhandled meanwhile.
  void bestEffort("unknown", begun)
  return page.prover.runUserFlow(async () => {
    await begun
    return operate(session, cancelled, input.operationId, run, txHashOf, opts)
  })
}

/** How a begun operation is sent: a `background` one is a Task's, begun as background. */
export interface BegunOptions {
  background?: boolean
}

/**
 * Run `run` as an operation its caller already began, such as a link's publish begun in the write
 * that saved it. A user's runs behind the single-flight gate. A `background` one waits its turn on
 * the background proving reservation, behind the user's. It ends as {@link runOperation}'s does.
 */
export function runBegunOperation<T>(
  session: RunSession,
  cancelled: FlowCancelled,
  operationId: string,
  run: (op: OperationHandle) => Promise<T>,
  { background = false }: BegunOptions = {},
): Promise<T> {
  const { prover } = session.page
  const send = () => operate(session, cancelled, operationId, run)
  return background ? prover.runBackground(send) : prover.runUserFlow(send)
}

/**
 * Run `run` as one user operation that is NOT behind the gate: the bell lists it and it keeps the
 * tab, as {@link runOperation} does, but it raises no user flow. Use it for a long flow that sends
 * each transaction as its own gated step, such as an upgrade's send pass that waits for chain
 * events: a user flow held for that time would stop every background proof. `run` may run a user
 * flow for its own prompts, and may send through {@link runBackgroundOperation} outside of that
 * flow. It ends as a user operation would.
 */
export async function runListedOperation<T>(
  session: RunSession,
  cancelled: FlowCancelled,
  input: OperationInput,
  run: (op: OperationHandle) => Promise<T>,
): Promise<T> {
  await session.operations.begin(input)
  return operate(session, cancelled, input.operationId, run)
}

/**
 * Run `run` as one automatic operation no user started, such as an upgrade's transaction step: it
 * waits its turn on the background proving reservation, and its record is background, so nothing
 * lists it and leaving the page loses nothing. It ends as a user operation would.
 */
export function runBackgroundOperation<T>(
  session: RunSession,
  cancelled: FlowCancelled,
  input: OperationInput,
  run: (op: OperationHandle) => Promise<T>,
): Promise<T> {
  const { operations, page } = session
  return page.prover.runBackground(async () => {
    await operations.begin({ ...input, background: true })
    return operate(session, cancelled, input.operationId, run)
  })
}

export interface RunOptions {
  /**
   * A retry no user asked for, such as Home's automatic claim: a failure before its proof that a
   * later try may get past leaves no record, so the retries do not fill the history.
   */
  dropRetryable?: boolean
}

/** Runs a begun operation's flow and ends its record by how the flow ended. */
async function operate<T>(
  { operations, page }: RunSession,
  cancelled: FlowCancelled,
  operationId: string,
  run: (op: OperationHandle) => Promise<T>,
  txHashOf?: (result: T) => string | undefined,
  opts?: RunOptions,
): Promise<T> {
  const apply = (event: OperationEvent) =>
    bestEffort("storage.unavailable", operations.apply(operationId, event))
  /** The event, strictly: an operation that did not save it must not let the tx go out. */
  const strict = async (event: OperationEvent) => {
    if (!(await operations.apply(operationId, event)))
      throw new WalletError("invariant", `operation: no record for its ${event.type}`)
  }
  // On chain but unsettled. A hash the flow's record failed to save still takes it to `sent`.
  const toChain = async (txHash: string | undefined) => {
    if (txHash) await apply({ type: "sent", txHash })
  }
  let inFlight: { txHash: string | undefined } | undefined
  try {
    const result = await run({
      operationId,
      describe: (summary) => void apply({ type: "described", summary }),
      transfer: (transfer) => strict({ type: "transfer", transfer }),
      sent: (txHash) => strict({ type: "sent", txHash }),
      leaveToChain: (txHash) => void (inFlight = { txHash }),
    })
    if (inFlight) await toChain(inFlight.txHash)
    else await apply({ type: "settled", txHash: txHashOf?.(result), at: page.now() })
    return result
  } catch (err) {
    const record = await bestEffort("unknown", operations.get(operationId))
    const failed = {
      type: "failed",
      failure: { code: failureCodeOf(err) },
      at: page.now(),
    } as const
    if (err instanceof TxInFlightError) {
      await toChain(err.txHash)
    } else if (record?.state === "sent") {
      // The flow saw the chain turn it down: its failure is the specific one.
      await apply(failed)
    } else if (record?.state === "local") {
      // Nothing was lost before the proof began (a closed passkey prompt, a failed read): the
      // flow's screen reports it, and the record goes, or a transfer's stays as its history. Once
      // the screen has handed off, the record is the only report left.
      const lost = record.provingStartedAt !== undefined || record.handedOffAt !== undefined
      const passing =
        !record.kind || (!!opts?.dropRetryable && retryableFailure(failed.failure.code))
      if (cancelled(err) || (!lost && passing)) {
        await bestEffort("storage.unavailable", operations.remove(operationId))
      } else {
        await apply({ ...failed, quiet: !lost })
      }
    }
    throw err
  } finally {
    operations.release(operationId)
  }
}

/** Whether the tab may close for one operation: `keep` while this page proves it, `safe` once sent. */
export type TabLine = "keep" | "safe"

export function tabLineOf(record: OperationRecord | null, live: boolean): TabLine | undefined {
  if (record?.state === "sent" && record.flow !== "migration") return "safe"
  return record?.state === "local" && live ? "keep" : undefined
}

/** The tab line of the operation `operationId`, read off the session's records; none without one. */
export function selectTabLine(
  records: readonly OperationRecord[],
  live: ReadonlySet<string>,
  operationId: string | undefined,
): TabLine | undefined {
  if (!operationId) return undefined
  return tabLineOf(
    records.find((r) => r.operationId === operationId) ?? null,
    live.has(operationId),
  )
}

/** How long the keep-open notice says the tab may close, or that it failed, before it goes. */
export const SAFE_SHOWN_MS = 4000

/**
 * Whether the user's part is over: no passkey prompt is up, and an operation this page runs was
 * handed off as its sheet closed, or its proof started, which it does only once its passkey signed.
 * Until then the sheet has the user's attention, so the keep-open notice waits.
 */
export function userPartOver(
  records: readonly OperationRecord[],
  live: ReadonlySet<string>,
  signing: { started: number; ended: number },
): boolean {
  if (signing.started > signing.ended) return false
  return records.some(
    (r) =>
      !r.background &&
      live.has(r.operationId) &&
      (r.provingStartedAt !== undefined ||
        (r.handedOffAt !== undefined && !SHEET_STAYS.has(r.flow))),
  )
}

/** Flows whose sheet stays open after the hand-off, for approvals still to come. */
const SHEET_STAYS: ReadonlySet<string> = new Set(["migration", "migration-arrival", "backup-move"])

/** The operation the keep-open notice last followed, and when it first showed it sent. */
export interface KeepOpenShown {
  id: string
  safeAt?: number
}

export interface KeepOpenNotice {
  operation: OperationRecord
  /** `failed` once the operation it followed failed, shown for as long as `safe`. */
  line: TabLine | "failed"
}

/**
 * The operation this tab proves, and its tab line: `keep` while it binds the tab and the user's part
 * is over ({@link userPartOver}), then `safe` for a moment once it is sent, or `failed` once it
 * failed. A cancelled one shows nothing, and the bell keeps a failure after its moment.
 * `shown` is the `shown` the last call returned, the same object while it holds, and `now` the time.
 */
export function selectKeepOpenNotice(
  bound: OperationRecord | undefined,
  records: readonly OperationRecord[],
  shown: KeepOpenShown | undefined,
  now: number,
): { notice: KeepOpenNotice | undefined; shown: KeepOpenShown | undefined } {
  if (bound) {
    return {
      notice: { operation: bound, line: "keep" },
      shown: bound.operationId === shown?.id ? shown : { id: bound.operationId },
    }
  }
  const operation = records.find((r) => r.operationId === shown?.id)
  // A failing flow lets go of the tab before it records the failure: the keep line holds until then,
  // so the notice never leaves between its two lines.
  if (shown && operation?.state === "local") return { notice: { operation, line: "keep" }, shown }
  const failed = operation?.state === "failed"
  const sent = operation?.state === "sent" || operation?.state === "settled"
  if (!shown || !operation || !(sent || failed) || (sent && operation.flow === "migration"))
    return { notice: undefined, shown: undefined }
  const safeAt = shown.safeAt ?? now
  if (now - safeAt >= SAFE_SHOWN_MS) return { notice: undefined, shown: undefined }
  return {
    notice: { operation, line: failed ? "failed" : "safe" },
    shown: shown.safeAt === undefined ? { id: shown.id, safeAt } : shown,
  }
}

/**
 * The outermost operation a flow in this page runs: a live record with no parent, or whose parent
 * no longer runs. A child such as a claim's deposit address shows under it.
 */
export function currentOperation(
  records: readonly OperationRecord[],
  live: ReadonlySet<string>,
): OperationRecord | undefined {
  return records.find(
    (r) => !r.background && live.has(r.operationId) && (!r.parent || !live.has(r.parent)),
  )
}

/** The first value `pick` reads from `store`. Rejects with `aborted` once `signal` aborts. */
export function until<T, R>(
  store: ReadonlyStore<T>,
  pick: (value: T) => R | undefined,
  signal?: AbortSignal,
): Promise<R> {
  return new Promise<R>((resolve, reject) => {
    let ended = false
    let off: (() => void) | undefined
    const end = () => {
      ended = true
      off?.()
      signal?.removeEventListener("abort", aborted)
    }
    const aborted = () => {
      end()
      reject(new WalletError("aborted", "a store wait aborted"))
    }
    const read = () => {
      const found = ended ? undefined : pick(store.get())
      if (found === undefined) return
      end()
      resolve(found)
    }
    if (signal?.aborted) return aborted()
    signal?.addEventListener("abort", aborted)
    off = store.subscribe(read)
    // A store may call back inside `subscribe`, before `off` held its unsubscribe.
    if (ended) off()
    else read()
  })
}

/** The record `find` picks, once its Operation is `settled` or `failed`. */
export const operationEnded = (
  operations: Pick<Operations, "view">,
  find: (record: OperationRecord) => boolean,
  signal?: AbortSignal,
) =>
  until(
    operations.view,
    ({ records }) => {
      const record = records.find(find)
      return record?.state === "settled" || record?.state === "failed" ? record : undefined
    },
    signal,
  )
