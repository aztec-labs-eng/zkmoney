import { useCallback, useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { Card, Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import paylinkCoins from "../../assets/home/paylink-coins.webp"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { useDepositAdmission } from "../identity/admission"
import {
  getPendingStore,
  useRegistrationEscalated,
  useTagPresentationPending,
} from "./webRegistration"
import {
  quotedRegistrationKind,
  registrationQuote,
  scheduleForRecord,
  signedWithoutSchedule,
  termsUnpriced,
  useChainReadRetry,
  useDepositSkim,
  useRegistrationSchedule,
  useRegistrationTerms,
  useSweepDeductions,
} from "./registrationTerms"
import { REGISTRATIONS_PAUSED_NOTICE } from "./onboardingErrorCopy"
import { formatTokenAmount } from "./steps/DepositTermsRows"

import { registrationNeedsRefund, useRegistrationRefunded } from "./registrationQuoteRecovery"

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
function awaitingDepositRecord(): PendingRegistrationRecord | null {
  const identity = loadWalletIdentity()
  const record = getPendingStore().current()
  if (!identity?.pending || !record || record.phase !== "awaiting_deposit") return null
  return record.l2Address.toLowerCase() === identity.address.toLowerCase() ? record : null
}

/**
 * The standing reminder for a name entered before its deposit (registration-fee.md Campaign:
 * Free names enter at once, and a waived reload may enter early): what to send and how long is
 * left. Leads back to the pending step, which holds the address. Gone once the deposit is seen.
 */
export function SecureNameNoticeCard() {
  const navigate = useNavigate()
  const config = getConfig()
  const claiming = useTagPresentationPending()
  const escalated = useRegistrationEscalated()
  // Snapshot on the record key: the store hands out fresh objects, which would never settle.
  const key = useSyncExternalStore(
    (onChange) => getPendingStore().onListChanged(onChange),
    () => {
      const open = getPendingStore().current()
      return open ? `${open.account}:${open.phase}:${open.broadcast}` : null
    },
  )
  const account = key === null ? null : awaitingDepositRecord()?.account ?? null
  const record = account === null ? null : awaitingDepositRecord()
  const depositAdmitted = useDepositAdmission(record)
  const refunded = useRegistrationRefunded(record)
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const unsignedFallback = signedWithoutSchedule(terms)
  const [readAttempt, setReadAttempt] = useState(0)
  const retryReads = useCallback(() => setReadAttempt((n) => n + 1), [])
  const sweepFee = useDepositSkim(config, record !== null, readAttempt)
  const chainAmounts = useRegistrationSchedule(
    config,
    record !== null && unsignedFallback,
    readAttempt,
    sweepFee,
  )
  const deductions = useSweepDeductions(config, record?.depositToken, record !== null, readAttempt)
  useChainReadRetry(
    record !== null &&
      ((unsignedFallback && chainAmounts === undefined) ||
        sweepFee === undefined ||
        deductions === undefined),
    retryReads,
  )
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
  const needsRefund =
    (depositAdmitted || (refunded && terms?.earnedExpected === true)) &&
    registrationNeedsRefund(record, terms, true, sweepFee, deductions?.fpcCut)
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
        <span className="ww-banner__chevron">
          <Icon name="chevron-right" size={12} color="#fff" />
        </span>
      </button>
    )
  }
  // An unpriced quote cannot waive a fee it never priced, and cannot price this hero either.
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const schedule = scheduleForRecord(
    terms,
    unsignedFallback ? chainAmounts ?? undefined : undefined,
    record.fee !== undefined ? BigInt(record.fee) : undefined,
  )
  const fpcCut = deductions?.fpcCut
  // The banner is a prompt, so it quotes the asked deposit, not the schedule behind it.
  const kind = quotedRegistrationKind(feeWaived, schedule, fpcCut)
  const quote = kind === undefined ? undefined : registrationQuote(schedule, kind, fpcCut)
  const total = quote?.total
  const fee = quote?.fee
  const decimals = tokenDecimalsForNetwork(config.network)
  const label = (v: bigint) => formatTokenAmount(v, decimals, WALLET_TOKEN_SYMBOL)
  // What the deposit is spent on, and the balance it leaves, both wait on the funding cut, which is
  // a read the total does not need. Until it lands the banner names the total alone.
  const spent = fee === undefined || fpcCut === undefined ? undefined : fee + fpcCut
  const opening =
    spent === undefined || total === undefined ? undefined : total > spent ? total - spent : 0n
  const priced = spent === undefined ? undefined : `${label(spent)} fee`
  const split =
    total === undefined
      ? "Confirming your deposit amount."
      : priced === undefined || opening === undefined
      ? `Deposit ${label(total)}.`
      : `Deposit ${label(total)}: ${priced} plus ${label(opening)} opening balance.`
  const body = feeWaived && total !== undefined ? `${split} The tag is free.` : split
  // Past the stored deadline the resume path signs a fresh quote, so the banner leads back there.
  const quoteStale = terms !== null && terms.deadline > 0 && nowMs > terms.deadline * 1000
  const paused = unsignedFallback && chainAmounts === null
  // A live quote holds its amount, and that is the more useful headline. Without one the prompt is
  // the total; without a total the split below already says the amount is still being read.
  const held =
    terms !== null && terms.deadline > 0 && !quoteStale ? terms.deadline * 1000 : undefined
  const lead =
    held !== undefined
      ? `Amount held until ${formatDateLabel(held)}, ${formatTimeLabel(held)}.`
      : total === undefined
      ? undefined
      : `Deposit at least ${label(total)} to keep @${record.tag}.`

  return (
    <button
      type="button"
      className="zkm-btn-reset ww-banner ww-banner--activate"
      data-testid="secure-name-notice"
      aria-label={`Activate @${record.tag}`}
      onClick={() => navigate(`/claim/${record.tag}`)}
    >
      <span className="ww-banner__text">
        <span className="ww-banner__title">
          {paused
            ? "Activation is paused"
            : quoteStale
            ? "Refresh your deposit"
            : "Activate account"}
        </span>
        <span className="ww-banner__body">
          {paused ? (
            REGISTRATIONS_PAUSED_NOTICE
          ) : quoteStale ? (
            "The deposit amount needs a refresh. Open it to get the current amount."
          ) : (
            <>
              {lead !== undefined && (
                <>
                  {lead}
                  <br />
                </>
              )}
              {body}
            </>
          )}
        </span>
      </span>
      <img src={paylinkCoins} alt="" />
      <span className="ww-banner__chevron">
        <Icon name="chevron-right" size={12} color="#fff" />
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
