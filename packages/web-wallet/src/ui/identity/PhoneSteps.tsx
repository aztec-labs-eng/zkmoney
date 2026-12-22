import {
  APPROVE_AGAIN_COPY,
  type LaptopCreation,
  PHONE_STEPS_COPY,
  SIGN_IN_SHEET_COPY,
  SIGN_UP_SHEET_COPY,
  type PhoneReach,
  type SheetReopen,
  type SignUpChoice,
  type SignUpOptions,
  type SignUpSheetLine,
  type StepsHero,
} from "@obsidion/passkey-web"
import { useId, useRef, useState, type ReactNode } from "react"
import { Icon, PrimaryGradientButton, type IconName } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import { PASSKEYS_DOCS_URL, TERMS_URL } from "../../lib/links"
import { useSession } from "../../session/session"
import { TipRow } from "../parts/TipRow"
import type { GateState } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import type { BrowserPasskey } from "../../platform/browserPlatform"
import { PhoneLink } from "./PhoneLink/PhoneLink"
import type { PhoneLinkTarget } from "./PhoneLink/phoneLinkFor"
import { SignUpChoiceSelect } from "./SignUpChoiceSelect"
import { PHONE_CREATION, signUpSheetOptions } from "../../platform/auth/signUpSheetOptions"
import { useAnalytics } from "../../lib/analytics"
import { phoneHandoffShown } from "../../telemetry/phoneHandoffTelemetry"

export const SIGN_UP_ICONS: Readonly<Record<SignUpChoice, IconName>> = {
  "computer": "fingerprint",
  "1password": "lock",
  "proton": "lock",
  "phone": "qr-code",
  "phone-or-key": "qr-code",
  "key": "key",
}

function DocsLink() {
  const { label, anchor } = PHONE_STEPS_COPY.local.docs
  return (
    <div className="ww-phone-steps__facts">
      <a
        className="ww-phone-steps__docs"
        data-testid="phone-steps-docs"
        href={`${PASSKEYS_DOCS_URL}#${anchor}`}
        target="_blank"
        rel="noreferrer"
      >
        {label}
      </a>
    </div>
  )
}

export function StepsNote({ testId, children }: { testId?: string; children: ReactNode }) {
  return (
    <p className="ww-phone-steps__note" data-testid={testId}>
      <Icon name="info-circle" size={14} />
      {children}
    </p>
  )
}

function DeviceGlyph({ glyph }: { glyph: StepsHero["glyph"] }) {
  return (
    <svg viewBox="0 0 56 64" role="img" aria-hidden focusable="false">
      {glyph === "phone" ? (
        <>
          <rect
            x="11"
            y="3"
            width="34"
            height="58"
            rx="7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <rect x="22" y="8" width="12" height="2.5" rx="1.25" fill="currentColor" />
          <rect x="23" y="53" width="10" height="2.5" rx="1.25" fill="currentColor" opacity="0.5" />
        </>
      ) : (
        <>
          <rect
            x="3"
            y="20"
            width="40"
            height="24"
            rx="7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <path
            d="M43 27h7a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3h-7"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
          />
          <circle cx="17" cy="32" r="5" fill="none" stroke="currentColor" strokeWidth="2.5" />
        </>
      )}
    </svg>
  )
}

function WarningMark() {
  return (
    <svg viewBox="0 0 24 24" role="img" aria-hidden focusable="false">
      <circle cx="12" cy="12" r="12" fill="var(--accent-gold)" />
      <path d="M12 5.5v7.5" stroke="#141414" strokeWidth="2.6" strokeLinecap="round" />
      <circle cx="12" cy="17.6" r="1.6" fill="#141414" />
    </svg>
  )
}

export function KeyWarningLine({
  warning,
  testId = "phone-steps-key-warning",
}: {
  warning: { label: string; note: string; models?: string }
  testId?: string
}) {
  return (
    <TipRow
      testId={testId}
      className="ww-phone-steps__tiprow"
      mark={<Icon name="info-circle" size={14} />}
      label={warning.label}
    >
      <strong>{warning.label}</strong>
      <p>{warning.note}</p>
      {warning.models && <p>{warning.models}</p>}
    </TipRow>
  )
}

function SheetLine({ line }: { line: SignUpSheetLine }) {
  if (line.kind === "unfinished" || line.kind === "blocked") {
    return (
      <p
        className="ww-phone-steps__unfinished"
        role="alert"
        data-testid={`phone-steps-${line.kind}`}
      >
        {line.text}
      </p>
    )
  }
  return <StepsNote testId={`phone-steps-${line.kind}`}>{line.text}</StepsNote>
}

function SheetFoot({ onCancel, cancelLabel }: { onCancel?: () => void; cancelLabel: string }) {
  return (
    <>
      <p className="ww-phone-steps__legal">
        This is experimental software. Use at your own risk. By signing up you agree to the{" "}
        <a href={TERMS_URL} target="_blank" rel="noreferrer">
          Terms &amp; Conditions
        </a>
        .
      </p>
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="phone-steps-cancel"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </>
  )
}

export function ExtensionWarning({ text }: { text: string }) {
  return (
    <p className="ww-phone-steps__warning" role="alert" data-testid="phone-steps-extension-warning">
      {text}
    </p>
  )
}

export function PhoneSteps({
  onChoose,
  onCancel,
  cancelLabel = PHONE_STEPS_COPY.cancelLabel,
  reach,
  creation = PHONE_CREATION,
  openOn,
  reopened,
  phoneLink,
  details,
  disabled,
  loading,
  busy,
  warning,
  tag,
  title = SIGN_UP_SHEET_COPY.title,
}: {
  onChoose: (choice: SignUpChoice, supported: readonly string[], warning?: string) => void
  onCancel?: () => void
  cancelLabel?: string
  reach: PhoneReach
  creation?: LaptopCreation
  openOn?: SignUpChoice
  reopened?: SheetReopen
  phoneLink?: PhoneLinkTarget
  details?: ReactNode
  disabled?: boolean
  loading?: boolean
  busy?: string
  warning?: string
  tag?: string
  title?: string
}) {
  const pickerLabel = useId()
  const analytics = useAnalytics()
  const refusals = useStore(useSession().device, (s) => s.localRefusals)
  const sheet = useRef<SignUpOptions>(undefined)
  if (!loading && !busy && sheet.current === undefined) {
    sheet.current = signUpSheetOptions({
      creation,
      reach,
      preferred: openOn,
      reopened,
      refusals,
      phoneLink: phoneLink !== undefined,
    })
  }
  const [picked, setPicked] = useState<SignUpChoice>()
  const [link, setLink] = useState<"shown" | "closed">()
  const tagPill = tag && (
    <span className="ww-tag-pill ww-tag-pill--sm">
      <strong>@{tag}</strong>
      <span>.zk.money</span>
    </span>
  )
  const heading = (pill: ReactNode) => (
    <>
      <span className="ww-phone-steps__badge">
        <Icon name="key" size={28} color="#fff" />
      </span>
      <div className="ww-phone-steps__heading">
        <p className="ww-phone-steps__hero-title">{title}</p>
        {pill}
      </div>
      {details}
    </>
  )
  const top = heading(tagPill)

  const classes = "ww-invite-spinner ww-phone-steps ww-phone-steps--create"
  if (loading || busy || !sheet.current) {
    return (
      <div className={classes} data-testid="phone-steps">
        {top}
        {busy && warning && <ExtensionWarning text={warning} />}
        <PrimaryGradientButton
          title={busy ?? "Checking this browser…"}
          testId="phone-steps-loading"
          isLoading
        />
        <SheetFoot onCancel={onCancel} cancelLabel={cancelLabel} />
      </div>
    )
  }

  if (link === "shown" && phoneLink) {
    return (
      <div className={classes} data-testid="phone-steps" data-choice="phone">
        {heading(undefined)}
        <PhoneLink target={phoneLink} onBack={() => setLink("closed")} />
        <SheetFoot onCancel={onCancel} cancelLabel={cancelLabel} />
      </div>
    )
  }

  const { options, selected, line, warning: sheetWarning } = sheet.current
  const option = options.find((o) => o.id === (picked ?? selected)) ?? options[0]
  return (
    <div className={classes} data-testid="phone-steps" data-choice={option.id}>
      {top}
      {creation.chromeTip && (
        <StepsNote testId="phone-steps-chrome-tip">
          <span>
            <strong>{PHONE_STEPS_COPY.chromeTip.lead}</strong>{" "}
            {PHONE_STEPS_COPY.chromeTip[creation.chromeTip]}
          </span>
        </StepsNote>
      )}
      {line && <SheetLine line={line} />}
      {options.length > 1 && (
        <p className="ww-phone-steps__picker-label" id={pickerLabel}>
          {SIGN_UP_SHEET_COPY.pickerLabel}
        </p>
      )}
      <SignUpChoiceSelect
        options={options.map((o) => ({
          id: o.id,
          icon: SIGN_UP_ICONS[o.id],
          label: o.label,
          description: o.description,
        }))}
        selected={option.id}
        onChange={setPicked}
        labelledBy={pickerLabel}
        disabled={disabled}
        autoFocus={link === "closed"}
      />
      <div className="ww-phone-steps__advice">
        <div className="ww-phone-steps__advice" aria-live="polite" data-testid="phone-steps-advice">
          {option.advice.map((text) => (
            <StepsNote key={text}>{text}</StepsNote>
          ))}
        </div>
        {option.keyWarning && <KeyWarningLine warning={option.keyWarning} />}
        {option.helloWarning && (
          <KeyWarningLine warning={option.helloWarning} testId="phone-steps-hello-warning" />
        )}
        {option.protonWarning && (
          <KeyWarningLine warning={option.protonWarning} testId="phone-steps-proton-warning" />
        )}
      </div>
      <PrimaryGradientButton
        title={SIGN_UP_SHEET_COPY.continueLabel}
        testId="phone-steps-continue"
        isDisabled={disabled}
        onClick={() => {
          if (!option.phoneLink) return onChoose(option.id, option.supported, sheetWarning)
          phoneHandoffShown(analytics)
          setLink("shown")
        }}
      />
      <DocsLink />
      <SheetFoot onCancel={onCancel} cancelLabel={cancelLabel} />
    </div>
  )
}

export function SignInSheet({
  onContinue,
  onCancel,
  busy = false,
  cancelLabel = SIGN_IN_SHEET_COPY.cancelLabel,
}: {
  onContinue: () => void
  onCancel?: () => void
  busy?: boolean
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="sign-in-sheet">
      <p className="ww-phone-steps__hero-title">{SIGN_IN_SHEET_COPY.title}</p>
      <p className="ww-phone-steps__caption">{SIGN_IN_SHEET_COPY.subtitle}</p>
      <PrimaryGradientButton
        title={SIGN_IN_SHEET_COPY.continueLabel}
        testId="sign-in-continue"
        isLoading={busy}
        onClick={onContinue}
      />
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="sign-in-cancel"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  )
}

export function ApproveAgainStep({
  onContinue,
  onCancel,
  cancelLabel = APPROVE_AGAIN_COPY.cancelLabel,
}: {
  onContinue: () => void
  onCancel?: () => void
  cancelLabel?: string
}) {
  return (
    <div className="ww-invite-spinner ww-phone-steps" data-testid="approve-again">
      <div className="ww-phone-steps__hero">
        <DeviceGlyph glyph="phone" />
        <p className="ww-phone-steps__hero-title">
          <WarningMark />
          {APPROVE_AGAIN_COPY.title}
        </p>
      </div>
      <p className="ww-phone-steps__caption">{APPROVE_AGAIN_COPY.body}</p>
      <PrimaryGradientButton
        title={APPROVE_AGAIN_COPY.continueLabel}
        testId="approve-again-continue"
        onClick={onContinue}
      />
      {onCancel && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid="approve-again-cancel"
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      )}
    </div>
  )
}

export function GateStep({
  state,
  onCancel,
  cancelLabel,
  details,
  tag,
  onPick,
  phoneLink,
}: {
  state: Extract<GateState<BrowserPasskey>, { kind: "awaiting-action" }>
  onCancel?: () => void
  cancelLabel?: string
  details?: ReactNode
  phoneLink?: PhoneLinkTarget
  tag?: string
  onPick?: (warning: string | undefined) => void
}) {
  if (state.prompt === "approve-again") {
    return (
      <ApproveAgainStep
        onContinue={() => state.proceed()}
        onCancel={onCancel}
        cancelLabel={cancelLabel}
      />
    )
  }
  if (state.prompt === "sign-in") {
    return (
      <SignInSheet
        onContinue={() => state.proceed()}
        onCancel={onCancel}
        cancelLabel={cancelLabel}
      />
    )
  }
  return (
    <PhoneSteps
      onChoose={(choice, _supported, warning) => {
        onPick?.(warning)
        state.proceed(choice)
      }}
      onCancel={onCancel}
      cancelLabel={cancelLabel}
      reach={state.reach}
      creation={state.creation}
      openOn={state.openOn}
      reopened={state.reopened}
      phoneLink={phoneLink}
      details={details}
      tag={tag}
    />
  )
}
