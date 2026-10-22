import { useEffect, useRef, useState } from "react"
import { ConfirmationSheetDetailRow, PrimaryGradientButton } from "@obsidion/web-ds"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { fundingStarted, type BackupRotationRecord } from "@obsidion/front-core"
import { isPasskeyCancelled, passkeyWritten } from "@obsidion/passkey-web"
import { formatUnits } from "viem"
import { tokenFigure } from "../../ui/format"
import { BackupCreationUnavailableError } from "../../platform/auth/backupCreation"
import {
  BackupStepError,
  LeftoverPasskeyError,
  approveBackupAdd,
  cancelBackupAdd,
  cancellable,
  checkBackupRoute,
  fundBackupAdd,
  inFlight,
  watchBackupAdd,
  type BackupAddDeps,
} from "./backupPasskeyAdd"
import {
  attentionCopy,
  fundCopy,
  panelCopy,
  rotationSteps,
  stepDetail,
  stepIndex,
} from "./backupPasskeyCopy"
import "./backupPasskey.css"

export const formatDai = (atomic: bigint) =>
  tokenFigure(formatUnits(atomic, DEFAULT_DECIMALS), "DAI")

/**
 * Logs a failure by its name and, for a step the record refused, its code. No message, cause or
 * field reaches the console: the driver's and the settlement's errors are not a secrecy boundary.
 */
export function warnFailure(what: string, error: unknown): void {
  if (error instanceof LeftoverPasskeyError)
    return warnFailure(`${what} after creation`, error.cause)
  const name = error instanceof Error ? error.name : typeof error
  const code = error instanceof BackupStepError ? ` ${error.code}` : ""
  console.warn(`[backup-passkey] ${what}: ${name}${code}`)
}

/**
 * What an action's failure says, in the user's terms, with the leftover line once when a passkey
 * was written before the failure: by the driver's own marker, or by a step after it returned.
 */
export function errorLine(error: unknown): string {
  if (error instanceof LeftoverPasskeyError)
    return `${failureLine(error.cause)} ${panelCopy.leftoverPasskey}`
  const line = failureLine(error)
  return written(error) ? `${line} ${panelCopy.leftoverPasskey}` : line
}

function written(error: unknown): boolean {
  try {
    return passkeyWritten(error)
  } catch {
    return false
  }
}

function failureLine(error: unknown): string {
  if (error instanceof BackupCreationUnavailableError) return panelCopy.unavailable
  try {
    if (isPasskeyCancelled(error)) return panelCopy.declined
  } catch {
    // An error whose fields throw when read is still a failure.
  }
  return panelCopy.unverifiable
}

function Steps({ record }: { record: BackupRotationRecord }) {
  const current =
    record.phase === "attention" || record.phase === "conflict" ? -1 : stepIndex(record)
  const detail = stepDetail(record)
  return (
    <ol className="ww-backup__steps" aria-label="Backup passkey steps">
      {rotationSteps.map((label, i) => {
        const state = current > i ? "done" : current === i ? "current" : "todo"
        return (
          <li
            key={label}
            className={`ww-backup__step ww-backup__step--${state}`}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className="ww-backup__step-label">{label}</span>
            {state === "current" && detail && <span className="ww-backup__detail">{detail}</span>}
          </li>
        )
      })}
    </ol>
  )
}

function FundScreen({
  record,
  busy,
  onFund,
  onCancel,
}: {
  record: BackupRotationRecord
  busy: boolean
  onFund: () => void
  onCancel: () => void
}) {
  const plan = record.plan!
  const amount = BigInt(plan.fundingAmount)
  const credited = BigInt(plan.credited)
  return (
    <div className="ww-backup__fund" data-testid="backup-fund">
      <p className="ww-supportid__note">{fundCopy.destination}</p>
      <code className="ww-addresses__value">{plan.address}</code>
      <div className="ww-backup__rows">
        <ConfirmationSheetDetailRow label={fundCopy.fees} value={formatDai(amount - credited)} />
        <ConfirmationSheetDetailRow label={fundCopy.receive} value={formatDai(credited)} />
        <ConfirmationSheetDetailRow
          label={fundCopy.approvals}
          value={fundCopy.approvalsValue(plan.approvals, plan.moves)}
        />
        <ConfirmationSheetDetailRow label={fundCopy.takes} value={fundCopy.takesValue} />
      </div>
      <p className="ww-supportid__note">{fundCopy.tabCanClose}</p>
      <p className="ww-supportid__note">{fundCopy.noCancel}</p>
      <div className="ww-backup__actions">
        <PrimaryGradientButton
          title={fundCopy.fund}
          isLoading={busy}
          onClick={onFund}
          testId="backup-fund-continue"
        />
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={onCancel}
          disabled={busy}
        >
          {panelCopy.cancel}
        </button>
      </div>
    </div>
  )
}

/**
 * A pending rotation from its saved record: the step it is on, what the user can do there, and
 * the side states. Runs the next step itself where none needs the user, and follows a funded
 * attempt through to done.
 */
export function BackupPasskeyPanel({
  record,
  deps,
  onCancelled,
  onFinished,
}: {
  record: BackupRotationRecord
  deps: BackupAddDeps
  /** The attempt was dropped; the caller shows the leftover-passkey line. */
  onCancelled: () => void
  onFinished: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [route, setRoute] = useState<"checking" | "ok" | "unreadable">()
  const [quoteRun, setQuoteRun] = useState(0)
  const [watchRun, setWatchRun] = useState(0)
  const latest = useRef(record)
  latest.current = record

  const run = async (step: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await step()
    } catch (err) {
      warnFailure("step failed", err)
      setError(errorLine(err))
    } finally {
      setBusy(false)
    }
  }

  // The quote runs on each visit to the Fund screen and on "Check again"; a route that stopped
  // paying parks the record, and one paying again returns it.
  const quoting =
    !fundingStarted(record) && (record.phase === "signed" || record.attention === "route")
  useEffect(() => {
    if (!quoting) return
    setRoute("checking")
    let cancelled = false
    checkBackupRoute(deps, latest.current).then(
      (next) => {
        if (!cancelled) setRoute(next.phase === "signed" ? "ok" : undefined)
      },
      (err) => {
        warnFailure("quote failed", err)
        if (!cancelled) setRoute("unreadable")
      },
    )
    return () => {
      cancelled = true
    }
  }, [deps, quoting, record.attemptId, quoteRun])

  // A funded attempt is followed from the phase it was reloaded at until it ends, the panel goes
  // away, or the user retries a watch that failed.
  const following = inFlight(record)
  useEffect(() => {
    if (!following) return
    const abort = new AbortController()
    watchBackupAdd(deps, latest.current, abort.signal).catch((err) => {
      if (abort.signal.aborted) return
      warnFailure("watch failed", err)
      setError(errorLine(err))
    })
    return () => abort.abort()
  }, [deps, following, record.attemptId, watchRun])
  const retryWatch = () => {
    setError(undefined)
    setWatchRun((n) => n + 1)
  }

  const cancel = () =>
    run(async () => {
      await cancelBackupAdd(deps, record)
      onCancelled()
    })
  const startOver = cancel
  const checkAgain = () => setQuoteRun((n) => n + 1)

  let body: React.ReactNode
  if (record.phase === "created") {
    body = (
      <div className="ww-backup__actions">
        <PrimaryGradientButton
          title={busy ? panelCopy.approving : panelCopy.approve}
          isLoading={busy}
          onClick={() => run(() => approveBackupAdd(deps, record))}
          testId="backup-approve"
        />
        <button
          type="button"
          className="zkm-btn-reset ww-deposit__link"
          onClick={cancel}
          disabled={busy}
        >
          {panelCopy.cancel}
        </button>
      </div>
    )
  } else if (record.phase === "signed" && !fundingStarted(record)) {
    body =
      route === "ok" ? (
        <FundScreen
          record={record}
          busy={busy}
          onFund={() => run(() => fundBackupAdd(deps, record))}
          onCancel={cancel}
        />
      ) : (
        <>
          <p className="ww-supportid__note" aria-live="polite">
            {route === "unreadable" ? (
              <>
                {panelCopy.unverifiable}{" "}
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit__link"
                  onClick={checkAgain}
                >
                  {panelCopy.tryAgain}
                </button>
              </>
            ) : (
              "Checking…"
            )}
          </p>
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            onClick={cancel}
            disabled={busy}
          >
            {panelCopy.cancel}
          </button>
        </>
      )
  } else if (record.phase === "done") {
    body = (
      <>
        <p className="ww-supportid__note">{panelCopy.doneLine}</p>
        <PrimaryGradientButton
          title={panelCopy.done}
          onClick={() =>
            run(async () => {
              await deps.store.remove(record.owner)
              onFinished()
            })
          }
          testId="backup-done"
        />
      </>
    )
  } else if (record.phase === "conflict") {
    body = (
      <>
        <p className="ww-supportid__note">{panelCopy.conflict}</p>
        {cancellable(record) && (
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            onClick={startOver}
            disabled={busy}
          >
            {panelCopy.startOver}
          </button>
        )}
      </>
    )
  } else if (record.phase === "attention" && record.attention) {
    const copy = attentionCopy(record.attention, record)
    // A recheck that could not complete says so; the parked verdict is not repeated as current.
    const line =
      record.attention === "route" && route === "unreadable" ? panelCopy.unverifiable : copy.line
    body = (
      <>
        <p className="ww-supportid__note">{line}</p>
        <div className="ww-backup__actions">
          {copy.actions.map((action) =>
            action === "checkAgain" ? (
              <PrimaryGradientButton
                key={action}
                title={panelCopy.checkAgain}
                isLoading={route === "checking"}
                onClick={checkAgain}
              />
            ) : (
              <button
                key={action}
                type="button"
                className="zkm-btn-reset ww-deposit__link"
                onClick={action === "cancel" ? cancel : startOver}
                disabled={busy}
              >
                {action === "cancel" ? panelCopy.cancel : panelCopy.startOver}
              </button>
            ),
          )}
        </div>
      </>
    )
  } else if (following && error) {
    body = (
      <PrimaryGradientButton
        title={panelCopy.tryAgain}
        onClick={retryWatch}
        testId="backup-watch-retry"
      />
    )
  } else if (cancellable(record)) {
    body = (
      <button
        type="button"
        className="zkm-btn-reset ww-deposit__link"
        onClick={cancel}
        disabled={busy}
      >
        {panelCopy.cancel}
      </button>
    )
  }

  return (
    <section className="ww-contacts__section ww-backup" data-testid="backup-panel">
      <span className="ww-contacts__label">Backup passkey</span>
      <Steps record={record} />
      {body}
      {record.phase !== "created" && cancellable(record) && (
        <p className="ww-supportid__note">{panelCopy.approvalStays}</p>
      )}
      <p className="ww-search__error" aria-live="assertive" data-testid="backup-error">
        {error}
      </p>
    </section>
  )
}
