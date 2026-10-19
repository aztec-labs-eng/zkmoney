import { useState } from "react"
import {
  PHONE_HELP_COPY as COPY,
  PHONE_STEPS_COPY,
  currentUserAgentInfoSync,
  extensionAnswersPasskeys,
} from "@obsidion/passkey-web"
import type { CloseAnswer } from "../lib/metrics"
import { type PhoneHelpCard, phoneHelpAnswer, phoneHelpAnswered } from "../lib/phoneHelpPings"
import { GlassPill, GradientButton } from "./Chrome"
import { LeftoverPasskeyLine } from "./LeftoverPasskeyLine"

/**
 * What a laptop sign-up sees when the browser's sheet closed before this computer received a
 * passkey. After the phone route: what to check, a retry, the phone link and the key, and an
 * optional "What happened?"; a sheet open long enough to scan may have left a passkey on the phone,
 * so that card links the cleanup entry. The phone link leads on Windows and Linux, the retry
 * elsewhere. Where a password manager's extension answers passkeys, its window may be what closed
 * the request: the title blames nothing, the manager's line comes first, and the phone link leads.
 * After the key route on a computer that can't reach a phone: the phone link first.
 */
export function PhoneHelp({
  card,
  onTryAgain,
  onSecurityKey,
  onPhoneLink,
  onBack,
}: {
  card: PhoneHelpCard
  onTryAgain: () => void
  onSecurityKey: () => void
  onPhoneLink: () => void
  onBack: () => void
}) {
  const extension = extensionAnswersPasskeys("create")
  const extensionLine = extension && (
    <p data-testid="phone-help-extension">{PHONE_STEPS_COPY.extension}</p>
  )
  if (card.sheet_route === "security_key") {
    return (
      <div className="lcw-result lcw-result--refusal" data-testid="phone-help" data-card="no-phone">
        <h2>{COPY.noPhone.title}</h2>
        {extensionLine}
        <p>{COPY.noPhone.body}</p>
        <GradientButton onClick={onPhoneLink}>{COPY.phoneLink}</GradientButton>
        <div className="lcw-result__actions">
          <GlassPill onClick={onSecurityKey}>{COPY.noPhone.retry}</GlassPill>
          <GlassPill onClick={onBack}>Back</GlassPill>
        </div>
      </div>
    )
  }
  const words = card.sheet_open === "under_10s" ? COPY.quick : COPY.slow
  const os = currentUserAgentInfoSync().osFamily
  const windows = os === "windows"
  const retry = { label: COPY.tryAgain, onClick: onTryAgain }
  const phone = { label: COPY.phoneLink, onClick: onPhoneLink }
  // A second try at the QR prompt seldom works on Windows or Linux, or past a manager's extension.
  const [lead, other] = windows || os === "linux" || extension ? [phone, retry] : [retry, phone]
  return (
    <div
      className="lcw-result lcw-result--refusal"
      data-testid="phone-help"
      data-card={card.sheet_open}
    >
      <h2>{extension ? COPY.extensionTitle : words.title}</h2>
      {extensionLine}
      {/* A manager can answer the retry before any QR prompt. */}
      {!(extension && words === COPY.quick) && <p>{words.body}</p>}
      {words === COPY.slow && <LeftoverPasskeyLine />}
      {windows && <p className="lcw-phone-help__windows">{COPY.windows}</p>}
      <GradientButton onClick={lead.onClick}>{lead.label}</GradientButton>
      <div className="lcw-result__actions">
        <GlassPill onClick={other.onClick}>{other.label}</GlassPill>
        <GlassPill onClick={onBack}>Back</GlassPill>
      </div>
      <button type="button" className="lcw-phone-steps__alt" onClick={onSecurityKey}>
        {COPY.securityKey}
      </button>
      <WhatHappened card={card} windows={windows} />
    </div>
  )
}

/** One pick answers; skipping sends nothing, and once answered the page load asks no more. */
function WhatHappened({ card, windows }: { card: PhoneHelpCard; windows: boolean }) {
  const [ask, setAsk] = useState<"open" | "thanked" | "closed">(() =>
    phoneHelpAnswered() ? "closed" : "open",
  )
  if (ask === "closed") return null
  if (ask === "thanked") {
    return (
      <div className="lcw-phone-help__ask">
        <p className="lcw-phone-help__thanks" role="status">
          {COPY.question.thanks}
        </p>
      </div>
    )
  }
  return (
    <div className="lcw-phone-help__ask">
      <label className="lcw-phone-help__ask-title" htmlFor="lcw-phone-help-answer">
        {COPY.question.title}
      </label>
      <select
        id="lcw-phone-help-answer"
        className="lcw-phone-help__select"
        defaultValue=""
        onChange={(event) => {
          phoneHelpAnswer(card, event.currentTarget.value as CloseAnswer)
          setAsk("thanked")
        }}
      >
        <option value="" disabled>
          {COPY.question.placeholder}
        </option>
        {COPY.question.answers
          .filter((answer) => windows || !("windowsOnly" in answer))
          .map((answer) => (
            <option key={answer.value} value={answer.value}>
              {answer.label}
            </option>
          ))}
      </select>
    </div>
  )
}
