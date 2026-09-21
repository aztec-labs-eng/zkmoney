import { useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { formatDateLabel, type PendingRegistrationRecord } from "@obsidion/front-core"
import { Card, Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import paylinkCoins from "../../assets/home/paylink-coins.webp"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useDepositAdmission } from "../identity/admission"
import {
  getPendingStore,
  registrationSwept,
  useRegistrationEscalated,
  useRegistrationPublishStalled,
  useTagPresentationPending,
} from "./webRegistration"
import {
  signedRegistrationAmounts,
  termsUnpriced,
  useDepositSkim,
  useRegistrationAmounts,
  useRegistrationTerms,
} from "./registrationTerms"
import { formatDepositAmount, formatDepositDue } from "./steps/DepositTermsRows"

import { registrationRecoveryNeeded, useRegistrationRefunded } from "./registrationQuoteRecovery"

const CLOCK_MS = 60_000

/** The active wallet's registration whose deposit landed and whose claim is on the wire: the
 *  only state that is genuinely "claiming". An unfunded or unbroadcast record is still waiting. */
function claimingRecord(): PendingRegistrationRecord | null {
  const identity = loadWalletIdentity()
  const record = getPendingStore().current()
  if (!identity?.pending || !record || record.phase !== "funded" || !record.broadcast) return null
  return record.l2Address.toLowerCase() === identity.address.toLowerCase() ? record : null
}

/** The active wallet's registration still waiting for its deposit, if any. */
export function awaitingDepositRecord(): PendingRegistrationRecord | null {
  const identity = loadWalletIdentity()
  const record = getPendingStore().current()
  if (!identity?.pending || !record || record.phase !== "awaiting_deposit") return null
  return record.l2Address.toLowerCase() === identity.address.toLowerCase() ? record : null
}

/**
 * What the activation surfaces read off the open record, as one snapshot: the store hands out
 * fresh objects, which would never settle. The custody stamps are in because a sweep or a funding
 * observed between polls changes them and nothing else.
 */
export function awaitingDepositKey(): string | null {
  const open = getPendingStore().current()
  if (!open) return null
  return [open.account, open.phase, open.broadcast, open.fundedAt, open.sweptAt, open.sweepTxHash]
    .map((v) => v ?? "")
    .join(":")
}

/**
 * The standing reminder for a name entered before its deposit (registration-fee.md Campaign:
 * Free names enter at once, and a waived reload may enter early): what to send and how long is
 * left. Opens the deposit prompt (`onActivate`), else leads to the pending step, which holds the
 * address. Gone once the deposit is seen.
 */
export function SecureNameNoticeCard({ onActivate }: { onActivate?: () => void } = {}) {
  const navigate = useNavigate()
  const config = getConfig()
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  const key = useSyncExternalStore(
    (onChange) => getPendingStore().onListChanged(onChange),
    awaitingDepositKey,
  )
  const account = key === null ? null : awaitingDepositRecord()?.account ?? null
  const record = account === null ? null : awaitingDepositRecord()
  const depositAdmitted = useDepositAdmission(record)
  const refunded = useRegistrationRefunded(record)
  const publishStalled = useRegistrationPublishStalled(record)
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const amounts = useRegistrationAmounts(config, record !== null)
  const sweepFee = useDepositSkim(config, record !== null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    if (!record) return
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [record])

  const identity = loadWalletIdentity()
  // The claim is still in flight: the same hero, holding, rather than a separate line on Home.
  // An escalated claim has no background driver left, so it says so and stays the way back in.
  if (claiming && identity?.handle && claimingRecord()) {
    return (
      <button
        type="button"
        className="zkm-btn-reset ww-banner ww-banner--activate"
        data-testid="claiming-notice"
        aria-label={`Claiming @${identity.handle}`}
        onClick={() => navigate(`/claim/${identity.handle}`)}
      >
        <span className="ww-banner__text">
          <span className="ww-banner__title">Claiming @{identity.handle}</span>
          <span className="ww-banner__body">
            {escalated
              ? "This is taking longer than expected. Check on it."
              : "Securing your tag. This only takes a moment."}
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        <span className="ww-banner__chevron">
          <Spinner size={12} color="#fff" />
        </span>
      </button>
    )
  }

  if (!record) return null
  const needsRefund = registrationRecoveryNeeded(
    record,
    terms,
    { depositAdmitted, refunded },
    sweepFee || undefined,
  )
  // A past refund holds this hero only while the restart it calls for is still owed: a registration
  // resumed under the corrected quote wants its deposit again.
  if (depositAdmitted || needsRefund) {
    return (
      <button
        type="button"
        className="zkm-btn-reset ww-banner ww-banner--activate ww-banner--registration-pending"
        data-testid="registration-pending-notice"
        aria-label={`Check registration for @${record.tag}`}
        onClick={() => navigate(`/claim/${record.tag}?recovery=1`)}
      >
        <span className="ww-banner__text">
          <span className="ww-banner__title">
            {needsRefund ? "Registration needs recovery" : "Deposit received"}
          </span>
          <span className="ww-banner__body">
            {needsRefund
              ? refunded
                ? "Your wallet is open. The old deposit was recovered. Register at the earned price."
                : "Your wallet is open. Recover the old deposit, then register at the earned price."
              : `Your wallet is open. Registration for @${record.tag} is still pending. Check its status. Do not send another deposit.`}
          </span>
        </span>
        <img src={paylinkCoins} alt="" />
        <span
          className="ww-banner__chevron"
          {...(needsRefund ? {} : { "data-testid": "deposit-detected" })}
        >
          {needsRefund ? (
            <Icon name="chevron-right" size={12} color="#fff" />
          ) : (
            <Spinner size={12} color="#fff" />
          )}
        </span>
      </button>
    )
  }
  // An unpriced quote cannot waive a fee it never priced, and cannot price this hero either.
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const signed = signedRegistrationAmounts(terms)
  const fee = signed?.fee ?? amounts.fee
  const minimum = signed?.minimum ?? amounts.minimum
  const total = minimum + fee
  const decimals = tokenDecimalsForNetwork(config.network)
  const label = (v: bigint) => formatDepositAmount(v, decimals)
  const amount = total > 0n ? `at least ${formatDepositDue(total, decimals)}` : "any amount"
  // A swept deposit is past its deadline and its publication: the sweep is what registers the name.
  const swept = registrationSwept(record)
  const expired = !swept && terms !== null && terms.deadline > 0 && nowMs > terms.deadline * 1000
  // An unpublished address is not asked for: the pending step's retry publishes it first.
  const stalled = !expired && !swept && publishStalled
  /**
   * The deposit landed at the address, or was already swept from it, and no detection tick has
   * promoted the record yet. The money is in: the hero says so and spins, rather than asking again
   * for what was just sent.
   */
  const detected = !expired && !stalled && (record.fundedAt !== undefined || swept)
  const reservedUntil = terms?.deadline ? formatDateLabel(terms.deadline * 1000) : ""

  return (
    <button
      type="button"
      className="zkm-btn-reset ww-banner ww-banner--activate"
      data-testid="secure-name-notice"
      aria-label={`Activate @${record.tag}`}
      onClick={() =>
        onActivate && !expired && !stalled ? onActivate() : navigate(`/claim/${record.tag}`)
      }
    >
      <span className="ww-banner__text">
        <span className="ww-banner__title">
          {expired ? `@${record.tag} is free again` : detected ? "Deposit received" : "Activate account"}
        </span>
        <span className="ww-banner__body">
          {expired ? (
            `Your reservation ended. Reserve it again if it is still available.`
          ) : stalled ? (
            `${
              reservedUntil ? `Reserved until ${reservedUntil}. ` : ""
            }Your deposit address was not published. Check on it to try again.`
          ) : detected ? (
            `Confirming it and registering @${record.tag}. This only takes a moment.`
          ) : (
            <>
              {reservedUntil
                ? `Reserved until ${reservedUntil}.`
                : `Deposit ${amount} to keep @${record.tag}.`}
              <br />
              {feeWaived
                ? `Deposit ${formatDepositDue(total, decimals)}: ${label(
                    fee,
                  )} network fee plus ${label(minimum)} opening balance. The tag is free.`
                : `Deposit ${formatDepositDue(total, decimals)}: ${label(fee)} tag plus ${label(
                    minimum,
                  )} opening balance.`}
            </>
          )}
        </span>
      </span>
      <img src={paylinkCoins} alt="" />
      <span
        className="ww-banner__chevron"
        {...(detected ? { "data-testid": "deposit-detected" } : {})}
      >
        {detected ? (
          <Spinner size={12} color="#fff" />
        ) : (
          <Icon name="chevron-right" size={12} color="#fff" />
        )}
      </span>
    </button>
  )
}

/**
 * The standing prompt for a nameless account: the wallet works, but receiving by tag, sponsored
 * fees, and messaging all wait on a registered name. Leads to the name step; the ceremony there
 * asserts the existing passkey instead of minting one.
 */
export function RegisterNameCard() {
  const navigate = useNavigate()
  const identity = loadWalletIdentity()
  if (!identity || identity.handle) return null
  return (
    <Card padding={16} style={{ marginBottom: 24 }}>
      <div
        data-testid="register-name-prompt"
        style={{ display: "flex", flexDirection: "column", gap: 10 }}
      >
        <span
          className="zkm-type-card-title"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          Pick your name
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          People pay a name, not an address. Register yours whenever you are ready.
        </span>
        <PrimaryGradientButton title="Register a name" onClick={() => navigate("/claim")} />
      </div>
    </Card>
  )
}
