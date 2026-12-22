import type { ReactNode } from "react"
import {
  APPLE_FLOOR_COPY,
  appleRefusedHere,
  CHROME_REFUSAL_COPY,
  type DevicePosture,
  EXTENSION_ADVICE_COPY,
  IN_APP_BROWSER_ROWS,
  isNoCredentialError,
  isPasskeyCancelled,
  LEFTOVER_PASSKEY_COPY,
  MAC_UPDATE_COPY,
  MAC_WRONG_KEY_ROW,
  MISMATCH_ROWS,
  macUpdateAdviceFor,
  PHONE_STEPS_COPY,
  REFUSAL_ROWS,
  type RefusalRow,
  refusalFor as sharedRefusalFor,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton, TextLink } from "@obsidion/web-ds"
import { diagnosticText } from "@obsidion/core/errors"
import { phoneInReach } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { codeCopy } from "@obsidion/wallet-features/errorCatalog"
import copy from "@obsidion/wallet-features/identity/PasskeyRefusal/PasskeyRefusal.copy"
import { useStore } from "@obsidion/front-core/react"
import {
  GRANTED_REGISTRATION,
  RESERVED_REGISTRATION,
  PASSKEY_NOT_OFFERED,
  NO_PASSKEY_RECORDED,
  PASSKEY_NOT_ON_DEVICE,
  PASSKEY_KEY_MISMATCH,
  REGISTRY_UNANCHORED,
  NOT_REPRODUCED_HERE,
  DIFFERENT_PASSKEY,
  INCONCLUSIVE,
  cardKey,
  type RouteRefusal,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"
import { useReport } from "../../errors/errorModal"
import { fmt } from "../../lib/fmt"
import { useAnalytics } from "../../lib/analytics"
import { PASSKEYS_DOCS_URL } from "../../lib/links"
import { inAppCardScreen } from "../../telemetry/inAppCardTelemetry"
import { OpenInBrowser } from "./OpenInBrowser/OpenInBrowser"

export type { RouteRefusal }

function MacUpdateLine() {
  const info = useStore(useSession().page.userAgent)
  const advice = info && macUpdateAdviceFor(info)
  if (!advice) return null
  return (
    <p
      className="ww-paylink-summary__caption ww-passkey-refusal__message"
      data-testid="passkey-mac-update"
    >
      {MAC_UPDATE_COPY[advice]}
    </p>
  )
}

function LeftoverPasskeyLine() {
  return (
    <p
      className="ww-paylink-summary__caption ww-passkey-refusal__message"
      data-testid="passkey-leftover"
    >
      {LEFTOVER_PASSKEY_COPY.line}
      <br />{" "}
      <TextLink href={`${PASSKEYS_DOCS_URL}#${LEFTOVER_PASSKEY_COPY.anchor}`} inline>
        {LEFTOVER_PASSKEY_COPY.link}
      </TextLink>
      .
    </p>
  )
}

function AppleFloorLine() {
  return (
    <p
      className="ww-paylink-summary__caption ww-passkey-refusal__message"
      data-testid="passkey-apple-floor"
    >
      <TextLink href={`${PASSKEYS_DOCS_URL}#${APPLE_FLOOR_COPY.anchor}`} inline>
        {APPLE_FLOOR_COPY.link}
      </TextLink>
    </p>
  )
}

export const isPasskeyNotOffered = (error: unknown): boolean =>
  isPasskeyCancelled(error) || isNoCredentialError(error)
const WALLET_ROWS: Record<string, RefusalRow> = {
  ...IN_APP_BROWSER_ROWS,
  "passkey.claimMismatch": { retry: true },
  "NotAllowedError": { retry: true },
  [PASSKEY_NOT_OFFERED]: { retry: true },
  [NO_PASSKEY_RECORDED]: { retry: false },
  [PASSKEY_NOT_ON_DEVICE]: { retry: true },
  [PASSKEY_KEY_MISMATCH]: { retry: false },
  [REGISTRY_UNANCHORED]: { retry: true },
  [NOT_REPRODUCED_HERE]: { retry: true },
  [DIFFERENT_PASSKEY]: { retry: true },
  [INCONCLUSIVE]: { retry: true },
  "passkey.envelopeUnopened": { retry: true },
  "passkey.setUnread": { retry: false },
  [GRANTED_REGISTRATION]: { retry: false },
  [RESERVED_REGISTRATION]: { retry: false },
}

type CardWords = { readonly title: string; readonly message?: string }

const CARDS: Readonly<Record<string, CardWords>> = copy.cards

const BACKUP_PROVIDER_ROW: RefusalRow = {
  ...REFUSAL_ROWS["passkey.providerUnsupported"]!,
  part: "body",
}

export function refusalFor(card: RouteRefusal): RefusalRow & CardWords {
  if ("code" in card && card.code === "passkey.storedAddressMismatch") {
    const verdict = card.data?.verdict
    if (verdict === "wrong-key" && card.macPhone)
      return { ...MAC_WRONG_KEY_ROW, ...copy.macWrongKey }
    if (verdict === "wrong-key" || verdict === "not-reproduced")
      return { ...MISMATCH_ROWS[verdict], ...copy.mismatch[verdict] }
  }
  if ("code" in card && card.code === "passkey.backupRefused" && card.data?.kind === "provider")
    return { ...BACKUP_PROVIDER_ROW, ...CARDS["passkey.providerUnsupported"]! }
  const key = cardKey(card)
  return { ...sharedRefusalFor(key, WALLET_ROWS), ...(CARDS[key] ?? copy.fallback) }
}

export type PromptCause = { title: string; detail: string }

export function promptCauses(posture: DevicePosture): PromptCause[] {
  const { synced, unseen, otherTag } = copy.causes
  return [
    synced,
    { title: unseen.title, detail: posture === "phone" ? unseen.phone : unseen.laptop },
    otherTag,
  ]
}

function reportableCause(error: RouteRefusal): Error {
  if (error.cause instanceof Error) return error.cause
  const { name, stack } = (error.cause ?? {}) as Record<string, unknown>
  const reported = new Error(diagnosticText(error.cause, "message", cardKey(error)))
  reported.name = typeof name === "string" ? name : cardKey(error)
  if (typeof stack === "string") reported.stack = stack
  return reported
}

export const leadsWithPhone = (error: RouteRefusal): boolean =>
  "code" in error && appleRefusedHere(error) && phoneInReach(error)

export function PasskeyRefusal({
  error,
  onRetry,
  onPhone,
  busy = false,
  causes,
  primary,
  exits,
  escapePath,
  reportContext = "passkey",
  testId = "passkey-refused",
  retryTestId = "passkey-retry",
}: {
  error: RouteRefusal
  onRetry?: () => void
  onPhone?: () => void
  busy?: boolean
  causes?: readonly PromptCause[]
  primary?: { title: string; onClick: () => void; testId?: string }
  exits?: ReactNode
  escapePath?: string
  reportContext?: string
  testId?: string
  retryTestId?: string
}) {
  const report = useReport()
  const { tracker } = useAnalytics().passkeys
  const row = refusalFor(error)
  const body = row.message ?? ("code" in error ? codeCopy(error, row.part) : error.words)
  const reportLink = (
    <TextLink
      inline
      className="ww-escape__report"
      testId="passkey-report"
      onClick={() =>
        report(reportableCause(error), reportContext, {
          title: fmt(copy.report.title, { name: cardKey(error) }),
          diagnostics: tracker.diagnostics(error),
        })
      }
    >
      {copy.report.link}
    </TextLink>
  )
  const canRetry = !!(row.retry && onRetry)
  const phoneLeads = !primary && !!onPhone && leadsWithPhone(error)
  const lead = phoneLeads
    ? { title: PHONE_STEPS_COPY.noPhone.back, onClick: onPhone, testId: "passkey-phone" }
    : primary
  const phoneExit = onPhone && phoneInReach(error) && !phoneLeads && (
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-invite-pill"
      data-testid="passkey-phone"
      disabled={busy}
      onClick={onPhone}
    >
      {PHONE_STEPS_COPY.noPhone.back}
    </button>
  )
  if (row.openInBrowser) {
    const cardScreen = inAppCardScreen(reportContext)
    return (
      <div className="ww-invite-spinner" data-testid={testId} data-reason={cardKey(error)}>
        <h2 className="ww-passkey-refusal__title">{row.title}</h2>
        <p role="alert" className="ww-paylink-summary__caption ww-passkey-refusal__message">
          {body}
        </p>
        {error.leftover && <LeftoverPasskeyLine />}
        <OpenInBrowser
          path={escapePath}
          retry={canRetry ? { onClick: onRetry!, busy, testId: retryTestId } : undefined}
          telemetry={cardScreen ? { when: "after_miss", screen: cardScreen } : undefined}
        />
        {exits}
        {reportLink}
      </div>
    )
  }
  return (
    <div className="ww-invite-spinner" data-testid={testId} data-reason={cardKey(error)}>
      <h2 className="ww-passkey-refusal__title">{row.title}</h2>
      <p role="alert" className="ww-paylink-summary__caption ww-passkey-refusal__message">
        {body}
      </p>
      {error.macUpdate && <MacUpdateLine />}
      {"code" in error && appleRefusedHere(error) && <AppleFloorLine />}
      {error.chromeAdvice && (
        <p
          className="ww-paylink-summary__caption ww-passkey-refusal__message"
          data-testid="passkey-chrome-advice"
        >
          {CHROME_REFUSAL_COPY}
        </p>
      )}
      {error.leftover && <LeftoverPasskeyLine />}
      {error.extensionAdvice && (
        <p
          className="ww-paylink-summary__caption ww-passkey-refusal__message"
          data-testid="passkey-extension-advice"
        >
          {EXTENSION_ADVICE_COPY[error.extensionAdvice]}
        </p>
      )}
      {causes && (
        <section className="ww-passkey-causes" data-testid="passkey-causes">
          <h3 className="ww-passkey-causes__heading">{copy.causes.heading}</h3>
          <ul className="ww-passkey-causes__list">
            {causes.map((cause) => (
              <li key={cause.title}>
                <strong className="ww-passkey-causes__title">{cause.title}</strong>
                <span className="ww-passkey-causes__detail">{cause.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {lead ? (
        <PrimaryGradientButton
          title={lead.title}
          testId={lead.testId}
          isLoading={busy}
          onClick={lead.onClick}
        />
      ) : (
        canRetry && (
          <PrimaryGradientButton
            title={copy.tryAgain}
            testId={retryTestId}
            isLoading={busy}
            onClick={onRetry}
          />
        )
      )}
      {lead && canRetry && (
        <button
          type="button"
          className="zkm-btn-reset zkm-pressable ww-invite-pill"
          data-testid={retryTestId}
          disabled={busy}
          onClick={onRetry}
        >
          {copy.tryAgain}
        </button>
      )}
      {phoneExit}
      {exits}
      {reportLink}
    </div>
  )
}
