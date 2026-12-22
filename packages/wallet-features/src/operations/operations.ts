import { bestEffort, TxInFlightError, WalletError, type ErrorCode } from "@obsidion/core/errors"
import type {
  OperationEvent,
  OperationKind,
  OperationRecord,
  Page,
  Session,
} from "@obsidion/front-core/headless"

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
  | "request-link"
  | "pay-details"
  | "split"
  | "split-update"
  | "split-cancel"
  | "migration"
  | "migration-arrival"
  | "savings"
  | "backup-move"

export type FlowCancelled = (err: unknown) => boolean

export function failureCodeOf(e: unknown): ErrorCode {
  if (e instanceof WalletError) return e.code
  return e instanceof Error && e.cause !== undefined ? failureCodeOf(e.cause) : "unknown"
}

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
  parent?: string
} & OperationKind

export interface OperationHandle {
  operationId: string
  describe(summary: string): void
  transfer(transfer: Extract<OperationEvent, { type: "transfer" }>["transfer"]): Promise<void>
  sent(txHash: string): Promise<void>
  leaveToChain(txHash: string | undefined): void
}

export type RunSession = Pick<Session, "operations"> & { page: Pick<Page, "prover" | "now"> }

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
  void bestEffort("unknown", begun)
  return page.prover.runUserFlow(async () => {
    await begun
    return operate(session, cancelled, input.operationId, run, txHashOf, opts)
  })
}

export interface BegunOptions {
  background?: boolean
}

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

export async function runListedOperation<T>(
  session: RunSession,
  cancelled: FlowCancelled,
  input: OperationInput,
  run: (op: OperationHandle) => Promise<T>,
): Promise<T> {
  await session.operations.begin(input)
  return operate(session, cancelled, input.operationId, run)
}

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
  dropRetryable?: boolean
}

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
  const strict = async (event: OperationEvent) => {
    if (!(await operations.apply(operationId, event)))
      throw new WalletError("invariant", `operation: no record for its ${event.type}`)
  }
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
      await apply(failed)
    } else if (record?.state === "local") {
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

export type TabLine = "keep" | "safe"

export function tabLineOf(record: OperationRecord | null, live: boolean): TabLine | undefined {
  if (record?.state === "sent" && record.flow !== "migration") return "safe"
  return record?.state === "local" && live ? "keep" : undefined
}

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

export const SAFE_SHOWN_MS = 4000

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

const SHEET_STAYS: ReadonlySet<string> = new Set(["migration", "migration-arrival", "backup-move"])

export interface KeepOpenShown {
  id: string
  safeAt?: number
}

export interface KeepOpenNotice {
  operation: OperationRecord
  line: TabLine | "failed"
}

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

export function currentOperation(
  records: readonly OperationRecord[],
  live: ReadonlySet<string>,
): OperationRecord | undefined {
  return records.find(
    (r) => !r.background && live.has(r.operationId) && (!r.parent || !live.has(r.parent)),
  )
}
