import { useEffect, useState, useSyncExternalStore } from "react"
import { useNavigate } from "react-router-dom"
import { WALLET_TOKEN_SYMBOL, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import type { PendingRegistrationRecord } from "@obsidion/front-core"
import { Card, PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { formatRemaining, useRegistrationAmounts, useRegistrationTerms } from "./registrationTerms"
import { formatTokenAmount } from "./steps/DepositTermsRows"
import { getPendingStore } from "./webRegistration"

const CLOCK_MS = 60_000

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
  // Snapshot on the record key: the store hands out fresh objects, which would never settle.
  const account = useSyncExternalStore(
    (onChange) => getPendingStore().onListChanged(onChange),
    () => awaitingDepositRecord()?.account ?? null,
  )
  const record = account === null ? null : awaitingDepositRecord()
  const terms = useRegistrationTerms(record?.account)
  const amounts = useRegistrationAmounts(config, record !== null)
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    if (!record) return
    const timer = setInterval(() => setNowMs(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [record])

  if (!record) return null
  const feeWaived = terms?.feeWaived === true
  const total =
    terms?.fee !== undefined && terms.minDeposit !== undefined
      ? BigInt(terms.minDeposit) + BigInt(terms.fee)
      : amounts.minimum + (feeWaived ? 0n : amounts.fee)
  const amount =
    total > 0n
      ? `at least ${formatTokenAmount(
          total,
          tokenDecimalsForNetwork(config.network),
          WALLET_TOKEN_SYMBOL,
        )}`
      : `some ${WALLET_TOKEN_SYMBOL}`
  const expired = terms !== null && terms.deadline > 0 && nowMs > terms.deadline * 1000
  const remaining = terms ? formatRemaining(terms.deadline * 1000, nowMs) : ""
  const window = remaining ? ` within ${remaining}` : " before your reservation ends"
  const body = expired
    ? `Your reservation for @${record.tag} has expired. If it is still free you can reserve it again.`
    : feeWaived
    ? `Deposit ${amount}${window} to keep @${record.tag}. The registration fee is waived.`
    : `Deposit ${amount}${window} to register @${record.tag}.`

  return (
    <Card padding={16} style={{ marginBottom: 24 }} data-testid="secure-name-notice">
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <span
          className="zkm-type-card-title"
          style={{ color: "var(--text-primary)", fontFamily: "var(--font-display)" }}
        >
          Secure @{record.tag}
        </span>
        <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
          {body}
        </span>
        <PrimaryGradientButton
          title={expired ? "Register again" : "Show deposit address"}
          onClick={() => navigate(`/claim/${record.tag}`)}
        />
      </div>
    </Card>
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
