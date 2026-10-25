/**
 * The sheets of the cutover flows: Move your funds (Figma 388:30582), the working beat
 * (409:36603), Leave (389:31506 / 392:2657), the error (409:37782), the destination (392:2145) and
 * the review (392:2317 / 392:3064 / 400:1998).
 */
import { useState } from "react"
import { isAddress } from "viem"
import {
  DestructiveActionButton,
  GradientSpinner,
  Icon,
  PrimaryGradientButton,
  TextField,
} from "@obsidion/web-ds"
import stopBadge from "../../assets/cutover/stop-badge.png"
import {
  destinationCopy,
  errorCopy,
  leaveCopy,
  moveFundsCopy,
  reviewCopy,
  workingCopy,
} from "./cutoverCopy"
import {
  Badge,
  Banner,
  CutoverSheet,
  DetailsCard,
  Lead,
  SheetTitle,
  TextButton,
  WhatHappensNext,
  type DetailRow,
} from "./parts"

export interface MoveFigures {
  total: string
  spendable: string
  savings: string
}

/** 2 · Sign: what the upgrade moves, and the passkey that starts it. */
export function MoveFundsSheet({
  figures,
  busy,
  onConfirm,
  onClose,
}: {
  figures: MoveFigures
  busy?: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <CutoverSheet label={moveFundsCopy.title} testId="cutover-move-funds" onClose={onClose}>
      <Badge icon="key" />
      <SheetTitle>{moveFundsCopy.title}</SheetTitle>
      <Lead>{moveFundsCopy.body}</Lead>
      <DetailsCard
        header={{ label: moveFundsCopy.moving, value: figures.total }}
        rows={[
          { label: "Spendable", value: figures.spendable },
          { label: "Savings", value: figures.savings },
        ]}
      />
      <WhatHappensNext
        title={moveFundsCopy.next}
        eyebrow={moveFundsCopy.nextEyebrow}
        steps={moveFundsCopy.steps}
      />
      <PrimaryGradientButton
        title={moveFundsCopy.button}
        isLoading={busy}
        testId="cutover-confirm-upgrade"
        onClick={onConfirm}
      />
    </CutoverSheet>
  )
}

export type WorkingBeat = "preparing" | "signing"

/** The beat over a working page: preparing, then the passkey; Cancel while the flow can honor it. */
export function WorkingSheet({
  beat,
  banner,
  onCancel,
}: {
  beat: WorkingBeat
  banner: { title: string; body: string }
  onCancel?: () => void
}) {
  return (
    <CutoverSheet label={workingCopy[beat]} role="alertdialog" testId="cutover-working">
      <div className="ww-cutover__working" aria-live="polite">
        <GradientSpinner size={48} />
        <span className="ww-cutover__working-stage">{workingCopy[beat]}</span>
        <Banner tone="warn" title={banner.title} body={banner.body} />
        <PrimaryGradientButton
          title={workingCopy.cancel}
          buttonStyle="dark"
          isDisabled={!onCancel}
          testId="cutover-cancel"
          onClick={onCancel}
        />
      </div>
    </CutoverSheet>
  )
}

/** Leave upgrade? / Cancel withdrawal?: the safe choice first, the stop under it. */
export function LeaveSheet({
  flow,
  onStay,
  onStop,
}: {
  flow: "upgrade" | "withdrawal"
  onStay: () => void
  onStop: () => void
}) {
  const copy = leaveCopy[flow]
  return (
    <CutoverSheet label={copy.title} role="alertdialog" testId="cutover-leave" onClose={onStay}>
      <span className="ww-cutover__hero" aria-hidden>
        <img src={stopBadge} alt="" />
      </span>
      <SheetTitle>{copy.title}</SheetTitle>
      <Lead>{copy.body}</Lead>
      <div className="ww-cutover__actions">
        <PrimaryGradientButton title={copy.stay} testId="cutover-stay" onClick={onStay} />
        <DestructiveActionButton title={copy.stop} icon="x-circle" onClick={onStop} />
      </div>
    </CutoverSheet>
  )
}

export interface ErrorDetails {
  what: string
  reference: string
  time: string
}

/** S3: what stopped the upgrade, with Retry and support. */
export function ErrorSheet({
  details,
  onRetry,
  onSupport,
  onClose,
}: {
  details: ErrorDetails
  onRetry: () => void
  onSupport: () => void
  onClose: () => void
}) {
  return (
    <CutoverSheet
      label={errorCopy.title}
      role="alertdialog"
      testId="cutover-error"
      onClose={onClose}
    >
      <Badge icon="alert-triangle" tone="error" />
      <SheetTitle>{errorCopy.title}</SheetTitle>
      <Lead>{errorCopy.body}</Lead>
      <div className="ww-cutover__card ww-cutover__summary">
        {(
          [
            [errorCopy.what, details.what],
            [errorCopy.reference, details.reference],
            [errorCopy.time, details.time],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="ww-cutover__row">
            <span>{label}</span>
            <span className="ww-cutover__row-value">{value}</span>
          </div>
        ))}
      </div>
      <div className="ww-cutover__actions">
        <PrimaryGradientButton title={errorCopy.retry} testId="cutover-retry" onClick={onRetry} />
        <TextButton onClick={onSupport}>{errorCopy.support}</TextButton>
      </div>
    </CutoverSheet>
  )
}

/** W3: the address the zk.money route pays, checked and ticked before Continue opens. */
export function DestinationSheet({
  onContinue,
  onClose,
}: {
  onContinue: (address: string) => void
  onClose: () => void
}) {
  const [address, setAddress] = useState("")
  const [checked, setChecked] = useState(false)
  const value = address.trim()
  const valid = isAddress(value)
  return (
    <CutoverSheet label={destinationCopy.title} testId="cutover-destination" onClose={onClose}>
      <SheetTitle>{destinationCopy.title}</SheetTitle>
      <Lead>{destinationCopy.subtitle}</Lead>
      <div className="ww-cutover__field">
        <TextField
          label={destinationCopy.label}
          placeholder="0x…"
          value={address}
          onChange={setAddress}
          error={value && !valid ? destinationCopy.invalid : undefined}
        />
      </div>
      {valid && (
        <div className="ww-cutover__valid" role="status">
          <Icon name="shield-check" size={18} />
          <span>
            <b>{destinationCopy.valid}</b>
            {destinationCopy.validBody}
          </span>
        </div>
      )}
      <label className="ww-cutover__check">
        <input
          type="checkbox"
          checked={checked}
          data-testid="cutover-address-checked"
          onChange={(e) => setChecked(e.target.checked)}
        />
        <span>{destinationCopy.check}</span>
      </label>
      <PrimaryGradientButton
        title={destinationCopy.continue}
        isDisabled={!valid || !checked}
        testId="cutover-destination-continue"
        onClick={() => onContinue(value)}
      />
    </CutoverSheet>
  )
}

export interface ReviewFigures extends MoveFigures {
  /** "-$0.35" on the zk.money route; "~$1.65" from the wallet. */
  fee: string
  receive: string
}

/**
 * W4 and F1 Review, and E2 when the wallet fee is more than the balance: the figures, then the
 * passkey. On E2 the upgrade is the primary and the withdrawal the quiet choice.
 */
export function ReviewSheet({
  route,
  wallet,
  address,
  figures,
  walletFee,
  lowBalance,
  busy,
  onConfirm,
  onUpgrade,
  onClose,
}: {
  route: "zk-money" | "wallet"
  /** The connected wallet's name, on the wallet route. */
  wallet?: string
  /** The address the zk.money route pays. */
  address?: string
  figures: ReviewFigures
  /** "~$1.65", on the wallet route. */
  walletFee?: string
  lowBalance?: boolean
  busy?: boolean
  onConfirm: () => void
  onUpgrade?: () => void
  onClose: () => void
}) {
  const walletName = wallet ?? "your wallet"
  const rows: DetailRow[] = [
    { label: reviewCopy.spendable, value: figures.spendable },
    { label: reviewCopy.savings, value: figures.savings },
    {
      label: reviewCopy.fee,
      value: figures.fee,
      ...(route === "wallet" ? { note: reviewCopy.feeNote } : {}),
    },
    { label: reviewCopy.receive, value: figures.receive },
  ]
  return (
    <CutoverSheet label={reviewCopy.title} testId="cutover-review" onClose={onClose}>
      <Badge icon="key" />
      <SheetTitle>{reviewCopy.title}</SheetTitle>
      <Lead>
        {lowBalance ? (
          reviewCopy.lowBody
        ) : route === "wallet" ? (
          reviewCopy.walletBody(walletName)
        ) : (
          <code style={{ overflowWrap: "anywhere" }}>{address}</code>
        )}
      </Lead>
      <DetailsCard header={{ label: reviewCopy.withdrawing, value: figures.total }} rows={rows} />
      {lowBalance && walletFee ? (
        <Banner
          tone="warn"
          title={reviewCopy.lowBanner.title}
          body={reviewCopy.lowBanner.body(walletFee, figures.total)}
        />
      ) : (
        <WhatHappensNext
          title={reviewCopy.next}
          eyebrow={reviewCopy.nextEyebrow}
          steps={route === "wallet" ? reviewCopy.walletSteps(walletName) : reviewCopy.zkMoneySteps}
        />
      )}
      {lowBalance && onUpgrade ? (
        <div className="ww-cutover__actions">
          <PrimaryGradientButton
            title={reviewCopy.upgradeInstead}
            testId="cutover-upgrade-instead"
            onClick={onUpgrade}
          />
          <TextButton testId="cutover-confirm-withdraw" onClick={onConfirm}>
            {reviewCopy.withdrawAnyway(figures.total)}
          </TextButton>
        </div>
      ) : (
        <PrimaryGradientButton
          title={reviewCopy.button}
          isLoading={busy}
          testId="cutover-confirm-withdraw"
          onClick={onConfirm}
        />
      )}
    </CutoverSheet>
  )
}
