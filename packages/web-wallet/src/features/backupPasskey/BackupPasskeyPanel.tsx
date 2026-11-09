import { useId, useState } from "react"
import {
  Icon,
  IconCircle,
  PrimaryGradientButton,
  RowChevron,
  Spinner,
  StatusBadge,
} from "@obsidion/web-ds"
import { backupFundingQuote, untippedFunding } from "@obsidion/front-core"
import { BACKUP_ADD_SHEET_COPY, windowsHelloBackupWarning } from "@obsidion/passkey-web"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { fmt } from "../../lib/fmt"
import { useL1Links, whenLabel } from "../../ui/detailRows"
import { shortAddr, usdFigure } from "../../ui/format"
import { DepositFact } from "../../ui/screens/DepositFact"
import { BroadcastStatusRow } from "../broadcasts/BroadcastStatusRow/BroadcastStatusRow"
import { KeyWarningLine, StepsNote } from "../identity/PhoneSteps"
import { SignUpChoiceSelect } from "../identity/SignUpChoiceSelect"
import {
  BALANCE_TIP_BLOCKED_COPY,
  SpeedRow,
  useSpeedChoice,
  useSpeedOutcome,
  type SpeedChoice,
  type SpeedOutcome,
} from "../withdraw/speedChoice"
import { etaLabel } from "../withdraw/WithdrawalSpeedPicker"
import speedCopy from "../withdraw/WithdrawalSpeedPicker.copy"
import { BACKUP_ADD_ICONS } from "./backupAddOptions"
import { failureLine, type BackupFailure } from "./backupFailure"
import {
  approveCopy,
  attentionLine,
  costCopy,
  entryCopy,
  formatDai,
  fundCopy,
  linksCopy,
  moveCopy,
  panelCopy,
  recoveryCopy,
  rotationSteps,
  stepDetail,
  stepIndex,
  type NamedLine,
} from "./backupPasskeyCopy"
import type { EntryAction } from "./backupPasskeyEntry"
import type {
  BackupActions,
  BackupPayFacts,
  BackupScreen,
  BackupScreenProps,
  RotationScreen,
} from "./backupScreen"
import "./backupPasskey.css"

/*
 * Today's Passkeys panel and add row, drawn from a screen's props. Each screen renders it until the
 * redesign's sheet for that screen replaces it.
 */

function Named({ line: [before, name, after] }: { line: NamedLine }) {
  return (
    <>
      {before}
      {name && <b>{name}</b>}
      {after}
    </>
  )
}

/** A failure on the step it stopped; a declined approval names the passkey to use. */
function stepLine(failure: BackupFailure, approver?: string): React.ReactNode {
  // A wrong passkey ends the prompt the way a closed one does.
  if (failure.step === "approve" && failure.kind === "declined")
    return <Named line={approveCopy.declined(approver)} />
  return failureLine(failure)
}

function Steps({ current, detail }: { current: number; detail?: React.ReactNode }) {
  return (
    <ol className="ww-backup__steps" aria-label="Backup passkey steps">
      {rotationSteps.map((label, i) => {
        const state = current > i ? "done" : current === i ? "current" : "todo"
        return (
          <li
            key={label}
            className={`zkm-step-row ww-backup__step ww-backup__step--${state}`}
            aria-current={state === "current" ? "step" : undefined}
          >
            <span className="zkm-step-row__bullet">
              {state === "done" ? (
                <Icon name="check" size={14} color="var(--accent-green)" />
              ) : (
                i + 1
              )}
            </span>
            <span className="zkm-step-row__text">
              <span className="ww-backup__step-label">{label}</span>
              {state === "current" && detail && <span className="ww-backup__detail">{detail}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

/** How long the first quote may take before the step goes on without it. */
const QUOTE_ANSWER_WITHIN_MS = 15_000

/**
 * The Fund step: the funding with a Standard/Faster choice that opens on Faster, since the tip is
 * small next to the wait it saves and the funding has to settle before the key is installed. The
 * tip rides inside the funding, so Faster is refused when the one-key account cannot fund both in
 * one transfer; a fit read that fails lets the tip through unchecked. While the funding goes out
 * the rows keep the choice it was priced with, so what they show is what the burn carries.
 */
function FundScreen({
  pay,
  busy,
  onFund,
  onCancel,
}: {
  pay: BackupPayFacts
  busy: boolean
  onFund: (proverTip: bigint) => void
  onCancel: () => void
}) {
  const base = untippedFunding(pay.plan)
  const live = useSpeedChoice({
    active: !busy,
    amount: base,
    initialSpeed: "faster",
    answerWithinMs: QUOTE_ANSWER_WITHIN_MS,
  })
  const covers =
    live.offer && pay.fit?.fits ? pay.fit.fits(base + live.offer.proverTip) : undefined
  const liveOutcome = useSpeedOutcome(live, covers, BALANCE_TIP_BLOCKED_COPY)
  // The choice the send was priced with, shown until the funding is out or the send failed.
  const [sent, setSent] = useState<{ choice: SpeedChoice; outcome: SpeedOutcome }>()
  const { choice, outcome } = busy && sent ? sent : { choice: live, outcome: liveOutcome }
  const { offer } = choice
  const { proverTip } = outcome
  const etaSeconds = offer
    ? proverTip > 0n
      ? offer.tippedEtaSeconds
      : offer.standardEtaSeconds
    : undefined
  const eta =
    etaSeconds === undefined ? undefined : fmt(speedCopy.eta, { eta: etaLabel(etaSeconds) })
  const waiting = choice.loading || (proverTip > 0n && !pay.fit?.done)
  // The chosen speed's tip rides in the withdrawal, so the quote is priced with it.
  const quote = backupFundingQuote({ ...pay.plan, fundingAmount: (base + proverTip).toString() })
  // Dollars, as the funding's Activity row and the balance show them.
  const usd = (atomic: bigint) => usdFigure(formatUnits(atomic, DEFAULT_DECIMALS))
  return (
    <div className="ww-backup__fund" data-testid="backup-fund">
      <div className="ww-sheet__facts">
        <DepositFact label={fundCopy.destination}>
          <b>{shortAddr(pay.address)}</b>
        </DepositFact>
        <DepositFact label={costCopy.sent}>
          <b>{usd(quote.sent)}</b>
        </DepositFact>
        {typeof quote.fees === "bigint" ? (
          <DepositFact label={costCopy.fees}>
            <b>-{usd(quote.fees)}</b>
          </DepositFact>
        ) : (
          <>
            <DepositFact label={costCopy.withdrawalFee}>
              <b>-{usd(quote.fees.withdrawal)}</b>
            </DepositFact>
            <DepositFact label={costCopy.accountChangeFee}>
              <b>-{usd(quote.fees.accountChange)}</b>
            </DepositFact>
          </>
        )}
        <DepositFact label={fundCopy.approvals}>
          <b>{fundCopy.approvalsValue(pay.approvals, pay.moves, pay.refunds)}</b>
        </DepositFact>
        <SpeedRow choice={choice} outcome={outcome} disabled={busy} />
        <DepositFact label={fundCopy.takes}>
          <b>{fundCopy.takesValue(eta)}</b>
        </DepositFact>
        <hr className="ww-divider" />
        <DepositFact label={fundCopy.receive}>
          <b>{usd(quote.credited)}</b>
        </DepositFact>
      </div>
      <div className="ww-backup__actions">
        <PrimaryGradientButton
          title={fundCopy.fund}
          isLoading={busy}
          isDisabled={waiting}
          onClick={() => {
            setSent({ choice, outcome })
            onFund(proverTip)
          }}
          testId="backup-fund-continue"
        />
        <SecondaryButton
          label={panelCopy.cancel}
          onClick={() => {
            setSent(undefined)
            onCancel()
          }}
          disabled={busy}
        />
      </div>
      <p className="ww-sheet__note ww-backup__fine">{fundCopy.afterSend}</p>
    </div>
  )
}

/** An address or a hash, linked to its explorer where the L1 has one. */
function ExplorerValue({ value, url }: { value: string; url?: string }) {
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {shortAddr(value)}
      <Icon name="share-box" size={12} color="currentColor" />
    </a>
  ) : (
    <b>{shortAddr(value)}</b>
  )
}

/** The card's own action, sized like the Activity row's so the card reads as one object. */
function CardAction({
  label,
  busy,
  onClick,
  testId,
}: {
  label: string
  busy: boolean
  onClick: () => void
  testId: string
}) {
  // The action bar wrapper gives the button its height: alone in the card's column, its flex basis
  // of 0 would collapse it.
  return (
    <div className="zkm-activity-row__actions">
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable zkm-activity-action zkm-activity-action--gradient"
        disabled={busy}
        aria-busy={busy || undefined}
        aria-label={busy ? label : undefined}
        onClick={onClick}
        data-testid={testId}
      >
        {busy ? <Spinner size={16} color="#fff" /> : label}
      </button>
    </div>
  )
}

const RECOVERY_BADGE = { held: "failed", sent: "pending", recovered: "cancelled" } as const

/**
 * An attempt whose funding has to go back, shown in place of the steps: none of the five steps is
 * true of an attempt that will not add its backup. Once sent there is no main button, so it does not
 * read as "press again"; a link still recovers funding that lands later.
 */
function RecoveryCard({
  screen,
  onRecover,
  onDone,
}: {
  screen: Extract<BackupScreen, { id: "recovery" }>
  onRecover: () => void
  onDone: () => void
}) {
  const { l1TxUrl, l1AddressUrl } = useL1Links()
  const { state, extra, busy, empty, recoveryTx, sipa } = screen
  const line =
    state !== "held"
      ? recoveryCopy.line[state]
      : extra
      ? recoveryCopy.line.extra
      : screen.damaged
      ? recoveryCopy.line.damaged
      : recoveryCopy.line.held
  return (
    <div className="zkm-activity-row ww-backup__recovery" data-testid="backup-recovery">
      <div className="zkm-activity-row__top">
        <IconCircle name="shield-exclamation" size={44} />
        <div className="zkm-activity-row__who">
          <span className="zkm-activity-row__name">
            {extra ? recoveryCopy.extraTitle : recoveryCopy.title}
          </span>
          <span className="zkm-activity-row__time">
            {extra ? recoveryCopy.extraSubtitle : recoveryCopy.started(whenLabel(screen.startedAt))}
          </span>
        </div>
        <StatusBadge label={recoveryCopy.badge[state]} badgeStyle={RECOVERY_BADGE[state]} />
      </div>
      <p className="ww-backup__recovery-line">{line}</p>
      <div className="ww-backup__recovery-facts">
        {screen.deposited !== undefined && (
          <DepositFact label={recoveryCopy.funding}>
            <b>{formatDai(screen.deposited)}</b>
          </DepositFact>
        )}
        {recoveryTx ? (
          <DepositFact label={recoveryCopy.recovery}>
            <ExplorerValue value={recoveryTx} url={l1TxUrl(recoveryTx)} />
          </DepositFact>
        ) : (
          sipa && (
            <DepositFact label={recoveryCopy.depositAddress}>
              <ExplorerValue value={sipa} url={l1AddressUrl(sipa)} />
            </DepositFact>
          )
        )}
      </div>
      {state === "held" && (
        <>
          <p className="ww-backup__recovery-note" aria-live="polite">
            {empty ? recoveryCopy.nothingYet : recoveryCopy.gas}
          </p>
          <CardAction
            label={recoveryCopy.recover}
            busy={busy}
            onClick={onRecover}
            testId="backup-recover"
          />
        </>
      )}
      {state === "sent" && (
        // The link stays after an empty check: funding that lands later keeps the same recovery, so
        // the empty note would never clear on its own.
        <p className="ww-backup__recovery-note" aria-live="polite">
          {empty ? (
            <span className="ww-backup__recovery-checked">
              <Icon name="check-circle" size={14} color="currentColor" />
              {recoveryCopy.nothingNew}
            </span>
          ) : (
            recoveryCopy.later
          )}{" "}
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            onClick={onRecover}
            disabled={busy}
            data-testid="backup-recover-later"
          >
            {recoveryCopy.checkAddress}
          </button>
        </p>
      )}
      {state === "recovered" && (
        <CardAction label={recoveryCopy.done} busy={busy} onClick={onDone} testId="backup-done" />
      )}
    </div>
  )
}

/** A step's way out, under its primary action. */
function SecondaryButton({
  label,
  onClick,
  disabled,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <PrimaryGradientButton
      title={label}
      buttonStyle="dark"
      isDisabled={disabled}
      onClick={onClick}
    />
  )
}

/** An attempt the user dropped: its passkey stays on the device. */
function CancelledLine() {
  return (
    <p className="ww-sheet__note" data-testid="backup-cancelled">
      {panelCopy.cancelled} {panelCopy.leftoverPasskey}
    </p>
  )
}

const actionLabel: Record<EntryAction, string> = {
  activity: "Activity",
  migration: "Upgrade",
  savings: "Savings",
}

/**
 * The add entry: on a laptop, a picker for where the backup passkey lives, then a row that presses
 * only once every condition holds, the first unmet one named under it.
 */
function EntryStandIn({
  screen,
  actions,
  failure,
}: BackupScreenProps<"keys"> & { failure?: BackupFailure }) {
  const pickerLabel = useId()
  const { add, place, busy, device } = screen
  const ready = add.kind === "ready"
  const option = place && place.options.find((o) => o.id === place.selected)
  const line =
    add.kind === "checking"
      ? entryCopy.checking
      : add.kind === "unreadable"
      ? entryCopy.unreadable
      : add.kind === "blocked"
      ? add.block.line
      : undefined
  const action = add.kind === "blocked" ? add.block.action : undefined
  const deviceLine = device && windowsHelloBackupWarning(device)
  return (
    <>
      {screen.cancelled && <CancelledLine />}
      {add.kind !== "none" && (
        <section className="ww-contacts__section" data-testid="backup-entry">
          <span className="ww-contacts__label">{panelCopy.title}</span>
          {place && option && ready && (
            <>
              <p className="ww-passkeys__picker-label" id={pickerLabel}>
                {BACKUP_ADD_SHEET_COPY.pickerLabel}
              </p>
              <SignUpChoiceSelect
                options={place.options.map((o) => ({
                  id: o.id,
                  icon: BACKUP_ADD_ICONS[o.id],
                  label: o.label,
                  description: o.description,
                }))}
                selected={option.id}
                onChange={actions.pick}
                labelledBy={pickerLabel}
                disabled={busy}
                testId="backup-add"
              />
              {(option.advice.length > 0 || option.keyWarning) && (
                <div className="ww-phone-steps__advice" data-testid="backup-add-advice">
                  {option.advice.map((text) => (
                    <StepsNote key={text}>{text}</StepsNote>
                  ))}
                  {option.keyWarning && <KeyWarningLine warning={option.keyWarning} />}
                </div>
              )}
            </>
          )}
          {ready && (
            <p className="ww-sheet__note" data-testid="backup-add-ahead">
              {approveCopy.ahead}
            </p>
          )}
          {ready && add.links > 0 && (
            <p className="ww-sheet__note" data-testid="backup-add-links">
              {linksCopy(add.links)}
            </p>
          )}
          <div className="ww-contacts__group">
            <button
              type="button"
              className={`zkm-btn-reset zkm-settings-row ww-passkeys__add${
                line ? " zkm-settings-row--described" : ""
              }`}
              disabled={!ready || busy}
              onClick={() => actions.add(option?.id)}
              data-testid="backup-add"
            >
              <span className="zkm-settings-row__leading">
                <IconCircle name="plus" />
              </span>
              <span className="zkm-settings-row__label">{entryCopy.row}</span>
              {line ? (
                <span className="zkm-settings-row__description" data-testid="backup-entry-line">
                  {line}
                </span>
              ) : (
                <span className="zkm-row-spacer" />
              )}
              {ready && !busy && (
                <span className="zkm-settings-row__trailing">
                  <RowChevron />
                </span>
              )}
            </button>
          </div>
          {((action && actions.act) || add.kind === "unreadable") && (
            <div className="ww-passkeys__links">
              {action && actions.act && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit__link"
                  onClick={() => actions.act?.(action)}
                  data-testid="backup-entry-action"
                >
                  {actionLabel[action]}
                </button>
              )}
              {add.kind === "unreadable" && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-deposit__link"
                  onClick={() => actions.retryRead("entry")}
                  data-testid="backup-entry-retry"
                >
                  {panelCopy.tryAgain}
                </button>
              )}
            </div>
          )}
          {deviceLine && (
            <p className="ww-sheet__note" data-testid="backup-windows10-line">
              {deviceLine}
            </p>
          )}
          {failure && (
            <p className="ww-search__error" aria-live="assertive">
              {failureLine(failure)}
            </p>
          )}
        </section>
      )}
    </>
  )
}

/** The step today's five a screen is on, and its line; -1 when a parked state is on none. */
function stepsOf(screen: RotationScreen): { current: number; detail?: React.ReactNode } {
  switch (screen.id) {
    case "approve":
      return {
        current: stepIndex(screen.progress),
        detail:
          screen.progress.stage === "sign" ? (
            <Named line={approveCopy.detail(screen.approver)} />
          ) : (
            stepDetail(screen.progress)
          ),
      }
    case "adding":
      return screen.delay === "route"
        ? { current: -1 }
        : { current: stepIndex(screen.progress), detail: stepDetail(screen.progress) }
    case "finish":
      if (screen.paused) return { current: -1 }
      return {
        current: stepIndex(screen.progress),
        detail:
          screen.ask === "approve" || screen.declined
            ? moveCopy.line(screen.progress)
            : screen.linkExpiring
            ? moveCopy.linkExpiring
            : stepDetail(screen.progress),
      }
    case "done":
      return { current: rotationSteps.length }
    default:
      return { current: -1 }
  }
}

/**
 * A pending rotation: the step it is on, what the user can do there, and the side states. The
 * session's driver resumes it; the host runs the steps the user taps.
 */
function RotationStandIn({
  screen,
  actions,
  failure: over,
}: {
  screen: RotationScreen
  actions: BackupActions
  failure?: BackupFailure
}) {
  const failure = over ?? (screen.id === "failed" ? screen.inline : screen.failure)
  const approver = "approver" in screen ? screen.approver : undefined
  const error = failure && stepLine(failure, approver)
  const stage = "progress" in screen ? screen.progress.stage : undefined
  const busy = "busy" in screen && screen.busy
  const checking = "checking" in screen && screen.checking
  const canCancel = "canCancel" in screen && screen.canCancel
  const cancel = <SecondaryButton label={panelCopy.cancel} onClick={actions.cancel} disabled={busy} />
  const tryAgain = (
    <PrimaryGradientButton
      title={panelCopy.tryAgain}
      isLoading={checking}
      onClick={actions.check}
      testId="backup-watch-retry"
    />
  )
  // The error is part of the line where the step itself is the check.
  let errorInline = false
  let body: React.ReactNode
  if (screen.id === "recovery") {
    body = <RecoveryCard screen={screen} onRecover={actions.recover} onDone={actions.finish} />
  } else if (screen.id === "approve" && screen.progress.stage === "sign") {
    body = (
      <div className="ww-backup__actions">
        <PrimaryGradientButton
          title={busy ? panelCopy.approving : approveCopy.button(approver)}
          isLoading={busy}
          onClick={actions.approve}
          testId="backup-approve"
        />
        {cancel}
      </div>
    )
  } else if (screen.id === "approve" && screen.sipa) {
    body = (
      <>
        <BroadcastStatusRow address={screen.sipa.toLowerCase()} />
        <div className="ww-backup__actions">
          {error && tryAgain}
          {cancel}
        </div>
      </>
    )
  } else if (screen.id === "approve" && screen.pay) {
    body = (
      <FundScreen pay={screen.pay} busy={busy} onFund={actions.fund} onCancel={actions.cancel} />
    )
  } else if (screen.id === "approve" && screen.progress.stage === "pay") {
    errorInline = true
    body = (
      <>
        <p className="ww-sheet__note" aria-live="polite">
          {error ? (
            <>
              {error}{" "}
              <button type="button" className="zkm-btn-reset ww-deposit__link" onClick={actions.check}>
                {panelCopy.tryAgain}
              </button>
            </>
          ) : (
            entryCopy.checking
          )}
        </p>
        {cancel}
      </>
    )
  } else if (screen.id === "done") {
    body = (
      <>
        <p className="ww-sheet__note">{panelCopy.doneLine}</p>
        <PrimaryGradientButton title={panelCopy.done} onClick={actions.finish} testId="backup-done" />
      </>
    )
  } else if (screen.id === "failed" && screen.failure.kind === "changed") {
    body = (
      <>
        <p className="ww-sheet__note">{panelCopy.conflict}</p>
        {canCancel && (
          <SecondaryButton label={panelCopy.startOver} onClick={actions.cancel} disabled={busy} />
        )}
      </>
    )
  } else if (
    (screen.id === "failed" && screen.failure.kind === "route") ||
    (screen.id === "adding" && screen.delay === "route")
  ) {
    // A recheck that could not complete says so; the parked verdict is not repeated as current.
    errorInline = true
    body = (
      <>
        <p className="ww-sheet__note">{error ? panelCopy.unverifiable : attentionLine.route}</p>
        {screen.id === "failed" && (
          <div className="ww-backup__actions">
            <PrimaryGradientButton
              title={panelCopy.checkAgain}
              isLoading={busy || checking}
              onClick={actions.check}
            />
            {canCancel && cancel}
          </div>
        )}
      </>
    )
  } else if (screen.id === "failed") {
    body = (
      <>
        <p className="ww-sheet__note">{attentionLine.corrupt}</p>
        <div className="ww-backup__actions">
          <SecondaryButton label={panelCopy.startOver} onClick={actions.cancel} disabled={busy} />
        </div>
      </>
    )
  } else if (screen.id === "finish" && screen.ask === "retry") {
    body = (
      <>
        {screen.paused && <p className="ww-sheet__note">{attentionLine.move}</p>}
        <div className="ww-backup__actions">
          <PrimaryGradientButton
            title={panelCopy.tryAgain}
            isLoading={busy || checking || screen.approving}
            onClick={actions.retryMove}
            testId="backup-move-retry"
          />
        </div>
      </>
    )
  } else if (screen.id === "finish" && (screen.ask === "approve" || screen.approving)) {
    body = (
      <div className="ww-backup__actions">
        <PrimaryGradientButton
          title={busy || screen.approving ? panelCopy.approving : approveCopy.button(approver)}
          isLoading={busy || screen.approving}
          onClick={actions.approveMove}
          testId="backup-move-approve"
        />
      </div>
    )
  } else if (error) {
    body = (
      <div className="ww-backup__actions">
        {tryAgain}
        {canCancel && cancel}
      </div>
    )
  } else if (canCancel) {
    body = cancel
  }
  const { current, detail } = stepsOf(screen)
  return (
    <section className="ww-contacts__section ww-backup" data-testid="backup-panel">
      {/* The recovery sheet's own title names the section. */}
      {screen.id !== "recovery" && (
        <>
          <span className="ww-contacts__label">{panelCopy.title}</span>
          <Steps current={current} detail={detail} />
        </>
      )}
      <p
        className="ww-search__error ww-backup__error"
        aria-live="assertive"
        data-testid="backup-error"
      >
        {errorInline ? undefined : error}
      </p>
      {body}
      {canCancel && stage !== "sign" && (
        <p className="ww-sheet__note ww-backup__fine">{panelCopy.approvalStays}</p>
      )}
    </section>
  )
}

/** Today's UI for `screen`, with `failure` shown on it when a sheet raised over it stands in. */
export function BackupStandIn({
  screen,
  actions,
  failure,
}: {
  screen: BackupScreen
  actions: BackupActions
  failure?: BackupFailure
}) {
  if ("under" in screen && screen.under)
    return <BackupStandIn screen={screen.under} actions={actions} failure={screen.failure} />
  switch (screen.id) {
    case "loading":
      return screen.rotation ? (
        <p className="ww-sheet__note" aria-live="polite">
          {entryCopy.checking}
        </p>
      ) : screen.cancelled ? (
        <CancelledLine />
      ) : null
    case "keys":
      return <EntryStandIn screen={screen} actions={actions} failure={failure} />
    case "unreadable":
      if (screen.read === "keys") return screen.cancelled ? <CancelledLine /> : null
      if (screen.read === "entry") return null
      return (
        <p className="ww-sheet__note" aria-live="polite">
          {entryCopy.unreadable}{" "}
          <button
            type="button"
            className="zkm-btn-reset ww-deposit__link"
            onClick={() => actions.retryRead(screen.read)}
            data-testid={screen.read === "records" ? "backup-store-retry" : "backup-deps-retry"}
          >
            {panelCopy.tryAgain}
          </button>
        </p>
      )
    case "approve":
    case "adding":
    case "finish":
    case "done":
    case "recovery":
    case "failed":
      return <RotationStandIn screen={screen} actions={actions} failure={failure} />
    // Reached only from the start screens' own buttons, which today's add row does not have.
    case "unavailable":
    case "firstPasskey":
    case "intro":
    case "place":
    case "blocked":
      return null
  }
}
