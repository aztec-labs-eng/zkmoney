import type { ReactNode } from "react"
import {
  APPLE_FLOOR_COPY,
  CHROME_REFUSAL_COPY,
  type DevicePosture,
  EXTENSION_ADVICE_COPY,
  IN_APP_BROWSER_ROWS,
  isNoCredentialError,
  isPasskeyCancelled,
  LEFTOVER_PASSKEY_COPY,
  MAC_UPDATE_COPY,
  MAC_WRONG_KEY_COPY,
  MISMATCH_COPY,
  macUpdateAdviceFor,
  PHONE_STEPS_COPY,
  type RefusalRow,
  type RefusalState,
  refusalFor as sharedRefusalFor,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { phoneInReach } from "@obsidion/wallet-features/flows/identity/ceremonyGate"
import { useStore } from "@obsidion/front-core/react"
import {
  STORED_ADDRESS_MISMATCH,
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
  BACKUP_ENVELOPE,
  SET_UNREAD,
  type RouteRefusal,
} from "@obsidion/front-core"
import { useSession } from "../../session/session"
import { useReport } from "../../errors/errorModal"
import { useAnalytics } from "../../lib/analytics"
import { PASSKEYS_DOCS_URL } from "../../lib/links"
import type { MismatchVerdict } from "../../platform/auth/WebAlphaAuthService"
import { inAppCardScreen } from "../../telemetry/inAppCardTelemetry"
import { OpenInBrowser } from "./OpenInBrowser/OpenInBrowser"

export type { RefusalState }

export type { RouteRefusal }

/** The update line, worded by the macOS version Client Hints report; a late answer still counts. */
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

/** The line under a refusal that left a passkey behind: where it is and how to delete it. */
function LeftoverPasskeyLine() {
  return (
    <p
      className="ww-paylink-summary__caption ww-passkey-refusal__message"
      data-testid="passkey-leftover"
    >
      {LEFTOVER_PASSKEY_COPY.line}
      <br />{" "}
      <a
        className="ww-invite__link"
        href={`${PASSKEYS_DOCS_URL}#${LEFTOVER_PASSKEY_COPY.anchor}`}
        target="_blank"
        rel="noreferrer"
      >
        {LEFTOVER_PASSKEY_COPY.link}
      </a>
      .
    </p>
  )
}

/** The link under an Apple Passwords refusal: where Apple Passwords works, and why. */
function AppleFloorLine() {
  return (
    <p
      className="ww-paylink-summary__caption ww-passkey-refusal__message"
      data-testid="passkey-apple-floor"
    >
      <a
        className="ww-invite__link"
        href={`${PASSKEYS_DOCS_URL}#${APPLE_FLOOR_COPY.anchor}`}
        target="_blank"
        rel="noreferrer"
      >
        {APPLE_FLOOR_COPY.link}
      </a>
    </p>
  )
}

export const isPasskeyNotOffered = (error: unknown): boolean =>
  isPasskeyCancelled(error) || isNoCredentialError(error)
/** The wallet's own refusals beside the shared rows: raised by onboarding, keyed by name like the rest. */
const WALLET_ROWS: Record<string, RefusalRow> = {
  ...IN_APP_BROWSER_ROWS,
  PasskeyMismatchError: { title: "This passkey opens a different account", retry: true },
  // Reached only when the closed prompt followed a saved passkey; a closed first prompt is no card.
  NotAllowedError: { title: "The passkey prompt was closed", retry: true },
  // The screen writes the messages of the by-tag rows: they name the tag and the device.
  [PASSKEY_NOT_OFFERED]: { title: "Your passkey wasn't offered", retry: true },
  [NO_PASSKEY_RECORDED]: { title: "No passkey recorded for this tag", retry: false },
  [PASSKEY_NOT_ON_DEVICE]: { title: "Passkey not on this device", retry: true },
  [PASSKEY_KEY_MISMATCH]: { title: "This passkey doesn't open this tag", retry: false },
  [REGISTRY_UNANCHORED]: { title: "Couldn't confirm this tag's record", retry: true },
  [NOT_REPRODUCED_HERE]: { title: "That didn't open your wallet", retry: true },
  // Retry reopens the browser's prompt, where the right passkey or another device is picked.
  [DIFFERENT_PASSKEY]: { title: "This passkey opens a different account", retry: true },
  [INCONCLUSIVE]: { title: "Couldn't confirm this passkey", retry: true },
  [BACKUP_ENVELOPE]: {
    title: "Couldn't open the wallet with this passkey",
    retry: true,
    message: "This passkey can't open the wallet on this device. Use another one.",
  },
  [SET_UNREAD]: {
    title: "Sign in with your @tag",
    retry: false,
    message:
      "This passkey's account has more passkeys than this sign-in could read. Type your @tag to sign in with it.",
  },
  [GRANTED_REGISTRATION]: {
    title: "You're through the queue",
    retry: false,
    message:
      "Your turn came up and your tag is held for you. Pick it back up below to finish signing " +
      "up — a wallet needs its tag before it can send or deposit.",
  },
  // No message: the screen writes it, naming the reserved tag.
  [RESERVED_REGISTRATION]: { title: "Your signup didn't finish", retry: false },
}

export function refusalFor(
  error: { name: string; macPhone?: boolean },
  verdict?: MismatchVerdict,
): RefusalRow {
  if (error.name === STORED_ADDRESS_MISMATCH && verdict) {
    return verdict === "wrong-key" && error.macPhone ? MAC_WRONG_KEY_COPY : MISMATCH_COPY[verdict]
  }
  return sharedRefusalFor(error, WALLET_ROWS)
}

export type PromptCause = { title: string; detail: string }

/**
 * The likely reasons a passkey prompt offered nothing, with the action each implies, most likely
 * first. The wallet cannot tell them apart; only the "browser can't see it" line depends on the
 * device, since the answer on a phone is its default browser and on a laptop the phone scanning the code.
 */
export function promptCauses(posture: DevicePosture): PromptCause[] {
  return [
    {
      title: "It hasn't synced yet",
      detail:
        "A passkey made minutes ago on another device can take a few minutes to arrive. Wait, then go back and try again.",
    },
    {
      title: "This browser can't see it",
      detail:
        posture === "phone"
          ? "If your password manager shows it, open zk.money in your phone's default browser."
          : "Go back and choose Show passkeys, then pick the phone that holds it.",
    },
    {
      title: "It's a different tag",
      detail: "Go back and check the tag, or sign in on the device you registered on.",
    },
  ]
}

/** The refusal's own error for a report, as an `Error` so the report keeps its message and stack. */
function reportableCause(error: RouteRefusal): Error {
  if (error.cause instanceof Error) return error.cause
  const { name, message, stack } = (error.cause ?? {}) as Record<string, unknown>
  // eslint-disable-next-line local/message-in-state -- ZKM-1895
  const reported = new Error(typeof message === "string" ? message : error.message)
  reported.name = typeof name === "string" ? name : error.name
  if (typeof stack === "string") reported.stack = stack
  return reported
}

/**
 * Apple Passwords was the pick, so another manager on this computer is the less likely way on: the
 * phone is the card's bright action.
 */
export const leadsWithPhone = (error: RouteRefusal): boolean =>
  error.appleRefusedHere === true && phoneInReach(error)

/**
 * A passkey refusal, rendered in place: title, the reason in plain words, a retry where one can
 * help, and whatever exits the surface offers. `reason` is the error's name for tests and analytics.
 * `causes` are the likely reasons, under one heading, where the wallet cannot tell them apart.
 * `primary` takes the gradient button, and the retry becomes a pill beside the exits. A row whose
 * way out is the phone's browser adds it; `escapePath` names the page to open. Every refusal ends
 * with a report link, whose report carries the passkey snapshot of the attempt the refusal ended.
 * `onPhone` is the way out of a refused creation on this computer: offered where the gate said a
 * phone can be reached, and the gradient button where the refusal `leadsWithPhone`.
 */
export function PasskeyRefusal({
  error,
  onRetry,
  onPhone,
  busy = false,
  causes,
  primary,
  exits,
  verdict,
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
  /** For a record mismatch, which verdict picks the copy and whether "try again" is offered. */
  verdict?: MismatchVerdict
  escapePath?: string
  reportContext?: string
  testId?: string
  retryTestId?: string
}) {
  const report = useReport()
  const { tracker } = useAnalytics().passkeys
  const row = refusalFor(error, verdict)
  const reportLink = (
    <button
      type="button"
      className="zkm-btn-reset ww-invite__link ww-escape__report"
      data-testid="passkey-report"
      onClick={() =>
        report(reportableCause(error), reportContext, {
          title: `Passkey refused: ${error.name}`,
          // Taken as the modal opens, so the capability reads had the sheet's time to answer.
          diagnostics: tracker.diagnostics(error),
        })
      }
    >
      Report this issue
    </button>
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
      <div className="ww-invite-spinner" data-testid={testId} data-reason={error.name}>
        <h2 className="ww-passkey-refusal__title">{row.title}</h2>
        <p role="alert" className="ww-paylink-summary__caption ww-passkey-refusal__message">
          {/* eslint-disable-next-line local/message-in-state -- ZKM-1895 */}
          {row.message ?? error.message}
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
    <div className="ww-invite-spinner" data-testid={testId} data-reason={error.name}>
      <h2 className="ww-passkey-refusal__title">{row.title}</h2>
      <p role="alert" className="ww-paylink-summary__caption ww-passkey-refusal__message">
        {/* eslint-disable-next-line local/message-in-state -- ZKM-1895 */}
        {row.message ?? error.message}
      </p>
      {error.macUpdate && <MacUpdateLine />}
      {error.appleRefusedHere && <AppleFloorLine />}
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
          <h3 className="ww-passkey-causes__heading">What could have gone wrong?</h3>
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
            title="Try again"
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
          Try again
        </button>
      )}
      {phoneExit}
      {exits}
      {reportLink}
    </div>
  )
}
