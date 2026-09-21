import { useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { formatDateLabel, type PendingRegistrationRecord } from "@obsidion/front-core"
import { Card, Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import paylinkCoins from "../../assets/home/paylink-coins.webp"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { boundTicketSignup } from "../paylink/ticketContinuation"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import {
  getPendingStore,
  useRegistrationEscalated,
  useTagPresentationPending,
} from "./webRegistration"
import {
  signedRegistrationAmounts,
  termsUnpriced,
  useRegistrationAmounts,
  useRegistrationTerms,
} from "./registrationTerms"
import { formatTokenAmount } from "./steps/DepositTermsRows"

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
  const terms = useRegistrationTerms(record?.account, record?.tag)
  const amounts = useRegistrationAmounts(config, record !== null)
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
  // An unpriced quote cannot waive a fee it never priced, and cannot price this hero either.
  const feeWaived = !termsUnpriced(terms) && terms?.feeWaived === true
  const signed = signedRegistrationAmounts(terms)
  const fee = signed?.fee ?? amounts.fee
  const minimum = signed?.minimum ?? amounts.minimum
  // A signed waiver's fee is the relayer's sweep, owed with the deposit; the chain schedule's fee
  // is the tag price a campaign hint waives.
  const total = minimum + (feeWaived && !signed ? 0n : fee)
  const decimals = tokenDecimalsForNetwork(config.network)
  const label = (v: bigint) => formatTokenAmount(v, decimals, WALLET_TOKEN_SYMBOL)
  const amount = total > 0n ? `at least ${label(total)}` : `some ${WALLET_TOKEN_SYMBOL}`
  const expired = terms !== null && terms.deadline > 0 && nowMs > terms.deadline * 1000
  const reservedUntil = terms?.deadline ? formatDateLabel(terms.deadline * 1000) : ""
  // A paylink-funded registration is never asked for an L1 deposit: its payment funds the SIPA.
  // Unclaimed, the link is still on this tab (or has to be reopened); claimed, the burn is in
  // flight and registration follows the sweep.
  const paylinkFunded = terms?.paylinkFunded === true && !expired
  const paylinkClaimed =
    paylinkFunded &&
    getWithdrawalStore()
      .list()
      .some(
        (w) =>
          w.recipient.toLowerCase() === record.sipaAddress.toLowerCase() && w.phase !== "failed",
      )
  const paylinkWaiting = paylinkFunded && !paylinkClaimed && boundTicketSignup(terms) !== null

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
          {expired
            ? `@${record.tag} is free again`
            : paylinkClaimed
            ? "Registration pending"
            : paylinkFunded
            ? "Claim your payment"
            : "Activate account"}
        </span>
        <span className="ww-banner__body">
          {expired ? (
            `Your reservation ended. Reserve it again if it is still available.`
          ) : paylinkClaimed ? (
            <>
              Payment claimed. @{record.tag} registers once the network sweeps the deposit.
              <br />
              Nothing to send.
            </>
          ) : paylinkFunded ? (
            <>
              @{record.tag} is reserved{reservedUntil ? ` until ${reservedUntil}` : ""}.
              <br />
              {paylinkWaiting
                ? "The payment you were sent funds it — claim it to finish."
                : "Open the payment link you were sent again to claim it and fund the tag."}
            </>
          ) : (
            <>
              {reservedUntil
                ? `Reserved until ${reservedUntil}.`
                : `Deposit ${amount} to keep @${record.tag}.`}
              <br />
              {feeWaived
                ? total > 0n
                  ? `Deposit ${label(total)} to keep it. The tag price is waived.`
                  : "Nothing more to deposit."
                : `Deposit ${label(total)}: ${label(fee)} tag plus ${label(
                    minimum,
                  )} opening balance.`}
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
