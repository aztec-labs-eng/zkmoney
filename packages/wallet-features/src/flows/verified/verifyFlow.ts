/**
 * The verify sheet's flow: a zkPassport request the phone answers with a proof, then `issue` as an
 * Operation. The open request outlives a reload in the tab's stash, and a sent `issue` is the
 * Operation's, so a reload picks up either.
 */
import { bestEffortSync, type ErrorCode } from "@obsidion/core/errors"
import {
  derived,
  loadRecords,
  memoryStore,
  type OperationRecord,
  type QueryEntry,
  type ReadonlyStore,
  type RecordSet,
} from "@obsidion/front-core/headless"
import { failureCodeOf, type OperationFlow } from "../../operations/operations"
import type { VerifyFlow, VerifyPorts, VerifyStep } from "./verifyTypes"
import { verifyTransition, type VerifyEvent } from "./verifyTransition"

/** The `issue` Operation's flow. */
export const CREDENTIAL_FLOW: OperationFlow = "credential"

const REQUEST_STASH = "zkm.verify.request"

/** The `issue` this page runs, or one a reload left on chain; the newest. */
function issueInFlight(
  records: readonly OperationRecord[],
  live: ReadonlySet<string>,
): OperationRecord | undefined {
  return records
    .filter(
      (r) =>
        r.flow === CREDENTIAL_FLOW &&
        (r.state === "sent" || (r.state === "local" && live.has(r.operationId))),
    )
    .sort((a, b) => b.startedAt - a.startedAt)[0]
}

const failureOf = (record: OperationRecord): ErrorCode =>
  record.failure?.code ?? (record.cause === "interrupted" ? "tx.interrupted" : "tx.failed")

export function openVerifyFlow<Proof>(ports: VerifyPorts<Proof>): VerifyFlow {
  const state = memoryStore<VerifyStep>({ kind: "idle" })
  const dispatch = (event: VerifyEvent) => state.set(verifyTransition(state.get(), event))
  const { operations, stash } = ports
  let shown: AbortSignal | undefined

  const stashed = () =>
    bestEffortSync("storage.unavailable", () => stash.get(REQUEST_STASH), null) ?? undefined
  const unstash = () =>
    bestEffortSync("storage.unavailable", () => stash.remove(REQUEST_STASH), undefined)

  const recordOf = (operationId: string) =>
    operations.view.get().records.find((r) => r.operationId === operationId)

  /** Follows `operationId`'s record until it ends, or the sheet goes. */
  const follow = (operationId: string, signal: AbortSignal) => {
    dispatch({ type: "issuing", operationId })
    let ended = false
    let off: (() => void) | undefined
    const check = () => {
      if (ended) return
      const record = recordOf(operationId)
      if (record?.state === "settled") dispatch({ type: "settled" })
      else if (record?.state === "failed") dispatch({ type: "failed", code: failureOf(record) })
      else return
      ended = true
      off?.()
    }
    // A view already in memory can call `check` inside `subscribe`, before `off` exists.
    off = operations.view.subscribe(check)
    check()
    if (ended) off()
    else signal.addEventListener("abort", off, { once: true })
  }

  const attempt = async (signal: AbortSignal) => {
    dispatch({ type: "requested" })
    const fail = (err: unknown) => {
      if (signal.aborted) return
      unstash()
      dispatch({ type: "failed", code: failureCodeOf(err) })
    }
    let records: readonly OperationRecord[]
    try {
      records = await loadRecords(operations.view)
    } catch (err) {
      return fail(err)
    }
    if (signal.aborted) return
    const running = issueInFlight(records, operations.live.get())
    if (running) return follow(running.operationId, signal)
    let proof: Proof
    try {
      const request = await ports.open(stashed(), signal)
      // The sheet went while the request opened: its proof rejects, and `fail` drops that.
      if (signal.aborted) return void request.proof.catch(fail)
      bestEffortSync(
        "storage.unavailable",
        () => stash.set(REQUEST_STASH, request.resume),
        undefined,
      )
      dispatch({ type: "opened", url: request.url })
      const stop = followPhone(request.phone, (stage) => dispatch({ type: "phone", stage }))
      try {
        proof = await request.proof
      } finally {
        stop()
      }
    } catch (err) {
      return fail(err)
    }
    // A sheet that went keeps the request: opened again, it gets the proof again.
    if (signal.aborted) return
    unstash()
    const operationId = `${CREDENTIAL_FLOW}_${crypto.randomUUID()}`
    follow(operationId, signal)
    await ports.issue(proof, operationId).catch((err: unknown) => {
      // A record the chain has, or one that failed, tells the outcome itself.
      const record = recordOf(operationId)
      if (!record || record.state === "local") fail(err)
    })
  }

  return {
    state: state.readonly,
    start(signal) {
      shown = signal
      void attempt(signal)
    },
    retry() {
      if (state.get().kind === "failed" && shown && !shown.aborted) void attempt(shown)
    },
  }
}

/** Calls `on` with each stage the phone reaches, the current one first. Returns the stop. */
function followPhone<S>(phone: ReadonlyStore<S | undefined>, on: (stage: S) => void): () => void {
  const emit = () => {
    const stage = phone.get()
    if (stage !== undefined) on(stage)
  }
  const stop = phone.subscribe(emit)
  emit()
  return stop
}

/**
 * When the credential was last written, ms: the end of the newest settled `issue`, or `openedAt`
 * when none settled since. It moves only when an `issue` settles, so a Task that runs on it runs
 * once per issue.
 */
export function issuedSince(
  operations: ReadonlyStore<RecordSet<OperationRecord>>,
  openedAt: number,
): ReadonlyStore<number> {
  return derived([operations], ({ records }) =>
    Math.max(
      openedAt,
      ...records
        .filter((r) => r.flow === CREDENTIAL_FLOW && r.state === "settled")
        .map((r) => r.endedAt ?? 0),
    ),
  )
}

/** Reads the credential again each time an `issue` settles. Returns the stop. */
export function readCredentialOnIssue(
  credential: Pick<QueryEntry<unknown>, "refresh">,
  operations: ReadonlyStore<RecordSet<OperationRecord>>,
): () => void {
  let seen: ReadonlySet<string> | undefined
  const check = () => {
    const { records, loaded } = operations.get()
    if (!loaded) return
    const settled = new Set(
      records
        .filter((r) => r.flow === CREDENTIAL_FLOW && r.state === "settled")
        .map((r) => r.operationId),
    )
    if (seen && [...settled].some((id) => !seen?.has(id))) credential.refresh()
    seen = settled
  }
  check()
  return operations.subscribe(check)
}
