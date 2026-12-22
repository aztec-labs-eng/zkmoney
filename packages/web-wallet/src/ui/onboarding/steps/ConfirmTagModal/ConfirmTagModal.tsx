import { type ReactNode, useState } from "react"
import { Icon, PrimaryGradientButton, Spinner, TextLink } from "@obsidion/web-ds"
import { normalizeTag } from "@obsidion/front-core"
import type { SignInKeyChoice } from "@obsidion/passkey-web"
import type { RememberedAccount } from "../../../../platform/auth/WebPasskeyIdentityMap"
import { KeyCards } from "../../../identity/KeyCards"
import { OnboardingCard } from "../../OnboardingCard"
import { tagError } from "@obsidion/wallet-features/registration/tagError"
import { fmt, fmtNodes } from "../../../../lib/fmt"
import copy from "@obsidion/wallet-features/onboarding/steps/ConfirmTagModal/ConfirmTagModal.copy"
import {
  noticeText,
  type ByTagNotice,
} from "@obsidion/wallet-features/onboarding/steps/ConfirmTagModal/byTagNotice"
import styles from "./ConfirmTagModal.module.css"

export type RowKeys = {
  credentialId: string
  choices: SignInKeyChoice[]
  reading?: boolean
  failed?: boolean
}

export type SignInStart = {
  candidates: RememberedAccount[]
  onCandidate: (candidate: RememberedAccount) => void
  keyed: ReadonlySet<string>
  rowKeys?: RowKeys
  onRowKey: (credentialId: string) => void
  onRowKeysAgain: () => void
  tagKeys?: SignInKeyChoice[]
  onTagKey: (credentialId: string) => void
  value: string
  onTagChange: (tag: string) => void
  onDifferentPasskey: () => void
  submitReady: boolean
  resolving: boolean
  slow: boolean
  prepared: "pending" | "ready" | "failed"
  onPrepareAgain: () => void
  notice?: ByTagNotice
  chooserFirst: boolean
  busy: boolean
  onEndpoints?: () => void
}

function RowKeysAction({
  rowKeys,
  caption,
  disabled,
  onChoose,
  onAgain,
}: {
  rowKeys: RowKeys
  caption: string
  disabled: boolean
  onChoose: (credentialId: string) => void
  onAgain: () => void
}) {
  if (rowKeys.reading) {
    return (
      <p
        className={`ww-invite__checking ${styles.keyStatus}`}
        role="status"
        data-testid="sign-in-account-keys-reading"
      >
        {copy.keysReading}
      </p>
    )
  }
  if (rowKeys.failed) {
    return (
      <p className="ww-invite-modal-error" role="alert" data-testid="sign-in-account-keys-failed">
        {copy.keysFailed}{" "}
        <TextLink testId="sign-in-account-keys-again" onClick={onAgain} inline>
          {copy.tryAgain}
        </TextLink>
      </p>
    )
  }
  return (
    <KeyCards
      caption={caption}
      verb={copy.logIn}
      choices={rowKeys.choices}
      disabled={disabled}
      onChoose={onChoose}
      testId="sign-in-account-keys"
    />
  )
}

function AccountRow({
  candidate,
  keyed,
  picked,
  disabled,
  onPick,
}: {
  candidate: RememberedAccount
  keyed: boolean
  picked: boolean
  disabled: boolean
  onPick: (candidate: RememberedAccount) => void
}) {
  const backupNote = candidate.backup && !keyed
  return (
    <li>
      <button
        type="button"
        className={`zkm-btn-reset zkm-pressable ${styles.row}${
          picked ? ` ${styles.selected}` : ""
        }`}
        data-testid="sign-in-account"
        aria-label={fmt(backupNote ? copy.signInAsBackup : copy.signInAs, {
          tag: candidate.usertag,
        })}
        aria-pressed={keyed ? picked : undefined}
        disabled={disabled}
        onClick={() => onPick(candidate)}
      >
        <span className={styles.tag}>
          {fmt(copy.tag, { tag: candidate.usertag })}
          <span className={styles.domain}>{copy.domain}</span>
          {backupNote && (
            <span className={styles.note} data-testid="sign-in-account-backup">
              {copy.backupPasskey}
            </span>
          )}
        </span>
        {picked ? (
          <span className={`zkm-on-brand ${styles.check}`} aria-hidden="true">
            <Icon name="check" size={12} color="#fff" strokeWidth={3} />
          </span>
        ) : (
          <span className={styles.go} aria-hidden="true">
            ›
          </span>
        )}
      </button>
    </li>
  )
}

function SignInAction({
  start,
  selected,
  tagKeys,
  disabled,
  canSubmit,
  dimmed,
  submit,
  submitTitle,
  onShowPasskeys,
  foot,
  endpoints,
}: {
  start?: SignInStart
  selected?: RememberedAccount
  tagKeys?: SignInKeyChoice[]
  disabled: boolean
  canSubmit: boolean
  dimmed: boolean
  submit: () => void
  submitTitle: string
  onShowPasskeys?: () => void
  foot: ReactNode
  endpoints: ReactNode
}) {
  if (start && selected && start.rowKeys) {
    return (
      <>
        <RowKeysAction
          rowKeys={start.rowKeys}
          caption={fmt(copy.logInAs, { tag: selected.usertag })}
          disabled={disabled}
          onChoose={start.onRowKey}
          onAgain={start.onRowKeysAgain}
        />
        {foot}
        {endpoints}
      </>
    )
  }
  if (start && tagKeys) {
    return (
      <>
        <KeyCards
          caption={copy.logInWith}
          verb={copy.logIn}
          choices={tagKeys}
          disabled={disabled}
          onChoose={start.onTagKey}
          testId="sign-in-tag-keys"
        />
        {foot}
        {endpoints}
      </>
    )
  }
  if (start?.chooserFirst) {
    return (
      <>
        <PrimaryGradientButton
          title={copy.showPasskeys}
          testId="sign-in-show-passkeys"
          isDisabled={start.prepared !== "ready"}
          isLoading={start.busy}
          onClick={onShowPasskeys}
        />
        <button
          type="button"
          className={`zkm-btn-reset zkm-pressable ww-invite-pill ${styles.alt}`}
          data-testid="sign-in-login"
          disabled={!canSubmit && !dimmed}
          aria-disabled={dimmed || undefined}
          onClick={submit}
        >
          <span className={start.slow ? styles.held : undefined}>{submitTitle}</span>
          {start.slow && (
            <span className={styles.spinner}>
              <Spinner size={14} />
            </span>
          )}
        </button>
        {endpoints}
      </>
    )
  }
  return (
    <>
      <PrimaryGradientButton
        title={submitTitle}
        testId={start ? "sign-in-login" : undefined}
        isDisabled={!canSubmit && !dimmed}
        isDimmed={dimmed}
        isLoading={(start?.busy || start?.slow) ?? false}
        onClick={submit}
      />
      {foot}
      {endpoints}
    </>
  )
}

export function ConfirmTagModal({
  initialHandle = "",
  error,
  submitTitle = copy.login,
  start,
  onConfirm,
  onShowPasskeys,
  onBack,
  onClose,
}: {
  initialHandle?: string
  error?: string
  submitTitle?: string
  start?: SignInStart
  onConfirm: (handle: string) => void
  onShowPasskeys?: () => void
  onBack?: () => void
  onClose: () => void
}) {
  const [own, setOwn] = useState(normalizeTag(initialHandle) ?? "")
  const [shapeShown, setShapeShown] = useState(false)
  const typed = start ? start.value : own
  const normalised = normalizeTag(typed)
  const valid = normalised !== null
  const prepared = !start || start.prepared === "ready"
  const busy = start?.busy ?? false
  const rowKeys = start?.rowKeys
  const selected = rowKeys && start?.candidates.find((c) => c.credentialId === rowKeys.credentialId)
  const tagKeys = !selected && start?.submitReady ? start.tagKeys : undefined
  const answered = start?.notice !== undefined && start.notice.kind !== "lookupFailed"
  const canSubmit = start
    ? valid && !start.resolving && !answered && !tagKeys && !selected && prepared && !busy
    : valid
  const dimmed = !valid && prepared && !busy && !selected
  const submit = () => {
    if (dimmed) return setShapeShown(true)
    if (canSubmit) onConfirm(typed)
  }
  const endpointsFoot = start?.onEndpoints && (
    <p className="ww-invite-modal-foot">
      {copy.ownNode}{" "}
      <TextLink testId="sign-in-endpoints" disabled={busy} onClick={start.onEndpoints} inline>
        {copy.endpoints}
      </TextLink>
    </p>
  )
  const foot = start ? (
    <p className="ww-invite-modal-foot">
      {copy.forgotTag}{" "}
      <TextLink
        testId="sign-in-show-passkeys"
        disabled={!prepared || busy}
        onClick={onShowPasskeys}
        inline
      >
        {copy.showPasskeys}
      </TextLink>
    </p>
  ) : (
    <p className="ww-invite-modal-foot">
      {copy.notYours}{" "}
      <TextLink testId="confirm-back" onClick={onBack} inline>
        {copy.goBack}
      </TextLink>
    </p>
  )
  return (
    <OnboardingCard onClose={onClose} className="ww-modal--create">
      <form
        data-testid={start ? "sign-in-start" : "confirm-tag"}
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="ww-invite-modal-head">
          <span className="ww-invite-modal-badge">
            <Icon name="user-search" size={28} color="#fff" />
          </span>
          <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">
            {start ? copy.typeTag : fmtNodes(copy.confirmTag, { br: <br /> })}
          </h2>
        </div>
        {start && start.candidates.length > 0 && (
          <div className="ww-invite-field">
            <span className="ww-invite-field__label">{copy.accounts}</span>
            <ul className={styles.list} data-testid="sign-in-accounts" aria-label={copy.accounts}>
              {start.candidates.map((candidate) => {
                const keyed = start.keyed.has(candidate.credentialId)
                return (
                  <AccountRow
                    key={candidate.credentialId}
                    candidate={candidate}
                    keyed={keyed}
                    picked={keyed && selected === candidate}
                    disabled={!prepared || busy}
                    onPick={start.onCandidate}
                  />
                )
              })}
            </ul>
          </div>
        )}
        <div className="ww-invite-field">
          <span className="ww-invite-field__label">{copy.yourTag}</span>
          <label className="ww-invite-field__input zkm-field-focus">
            <span>{copy.at}</span>
            <input
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-label={copy.yourTag}
              placeholder={copy.placeholder}
              value={typed}
              autoFocus
              data-autofocus
              disabled={busy}
              onChange={(e) => {
                const next = e.target.value.replace(/^@/, "").toLowerCase()
                setShapeShown(false)
                if (start) start.onTagChange(next)
                else setOwn(next)
              }}
            />
            <span>{copy.domain}</span>
          </label>
        </div>
        {shapeShown && !valid && !start?.notice && (
          <p className="ww-invite__error" role="alert">
            {tagError(typed, normalised)}
          </p>
        )}
        {start?.notice && (
          <p
            className="ww-invite-modal-error"
            role="alert"
            data-testid={`by-tag-${start.notice.kind}`}
          >
            {noticeText(start.notice)}
            {start.notice.kind === "listed" && (
              <>
                {" "}
                <TextLink
                  testId="by-tag-different-passkey"
                  disabled={busy}
                  onClick={start.onDifferentPasskey}
                  inline
                >
                  {copy.differentPasskey}
                </TextLink>
                .
              </>
            )}
            {start.notice.kind === "lookupFailed" && (
              <>
                {" "}
                <TextLink testId="by-tag-retry" onClick={submit} inline>
                  {copy.tryAgain}
                </TextLink>{" "}
                {copy.orShowPasskeys}
              </>
            )}
          </p>
        )}
        {start?.prepared === "failed" && (
          <p className="ww-invite-modal-error" role="alert" data-testid="sign-in-unprepared">
            {copy.unprepared}{" "}
            <TextLink testId="sign-in-prepare-again" onClick={start.onPrepareAgain} inline>
              {copy.tryAgain}
            </TextLink>
          </p>
        )}
        {error && (
          <p className="ww-invite-modal-error" role="alert">
            {error}
          </p>
        )}
        <SignInAction
          start={start}
          selected={selected}
          tagKeys={tagKeys}
          disabled={!prepared || busy}
          canSubmit={canSubmit}
          dimmed={dimmed}
          submit={submit}
          submitTitle={submitTitle}
          onShowPasskeys={onShowPasskeys}
          foot={foot}
          endpoints={endpointsFoot}
        />
      </form>
    </OnboardingCard>
  )
}
