import { useState, type ReactNode } from "react"
import type { RegistrationKind } from "@obsidion/core/types"
import { Icon } from "@obsidion/web-ds"
import { formatDateLabel, formatTimeLabel } from "@obsidion/wallet-features/dateLabels"
import type { PaylinkSignupQuote } from "@obsidion/wallet-features/paylink/paylinkSignupQuote"
import { OnboardingCard } from "../OnboardingCard"
import { WalletAboutLimitsSheet } from "../../limits/AboutLimitsSheet"
import { InfoButton } from "../../parts/InfoButton/InfoButton"
import type { LimitsTopic } from "@obsidion/wallet-features/limits/aboutLimitsView"
import {
  DepositTermsRows,
  formatDepositAmount,
  fundingAssetsLabel,
} from "../../deposit/DepositTermsRows/DepositTermsRows"
import { formatDepositDue } from "@obsidion/wallet-features/registration/depositAmounts"
import { PaylinkSignupRows } from "../steps/PaylinkSignupRows/PaylinkSignupRows"
import ethIcon from "../../../assets/deposit/ethereum.webp"
import { fmt, fmtNodes } from "../../../lib/fmt"
import copy from "@obsidion/wallet-features/onboarding/RegistrationSheet/RegistrationSheet.copy"
import styles from "./RegistrationSheet.module.css"
import { useSession } from "../../../session/session"
import { useDepositTokens } from "@obsidion/wallet-features/flows/sipa/useDepositTokens"
import { depositTokenIcon } from "../../parts/CoinIcon/coinIcons"

export interface RegistrationSheetProps {
  /** Bare tag, rendered as the @tag pill. */
  tag: string
  /** Sheet heading, with the wallet badge and tag. Absent where the body names the tag itself. */
  title?: string
  /** When the name's hold ends, unix ms. */
  reservedUntil?: number
  /** The Page's wall clock: which day the hold's date reads as today. */
  now: number
  /** State prose the design has no slot for: expired, wrong chain, queued. */
  note?: ReactNode
  /** What the registration costs, before the claim returns an address. */
  payment?: {
    chainLabel: string
    /** The deposit to ask for. Unknown while the schedule it is quoted on is still being settled. */
    total?: bigint
    fee?: bigint
    sweepFee?: bigint
    /** No schedule is being read: the sheet asks the total alone, with no fee or balance rows. */
    scheduleUnavailable?: boolean
    /** The schedule this registration is quoted on. */
    kind: RegistrationKind
    tokenSymbol: string
    /** The funding tokens the sweep swaps into the settlement token; unset where none are. */
    swapAssets?: string
    tokenDecimals: number
  }
  /** Paylink-funded signup: split the note instead of asking for an L1 deposit. The quote is
   *  absent while the figures that price it are unread. */
  settlement?: {
    quote?: PaylinkSignupQuote
    tokenSymbol: string
    tokenDecimals: number
    speed?: ReactNode
  }
  /** Inline feedback under the payment block. */
  notices?: ReactNode
  /** Caller CTAs — deposit, enter-now, log out. */
  actions?: ReactNode
  /** Withheld while the gate is not dismissible: a queued user has nothing to close back to. */
  onClose?: () => void
  onBack?: () => void
}

/**
 * The one registration sheet (Figma 10788:26927 / 10788:27111). Every surface that shows a
 * reservation opens this: the terms step with what it costs before the address exists, and the
 * pending step, whose notices resolve a registration that needs attention. A fixed sheet whose card scrolls, so the close button always sits in
 * the same corner.
 */
export function RegistrationSheet({
  tag,
  title,
  reservedUntil,
  now,
  note,
  payment,
  settlement,
  notices,
  actions,
  onClose,
  onBack,
}: RegistrationSheetProps) {
  return (
    <OnboardingCard className="ww-modal--create ww-reg-sheet" onClose={onClose} onBack={onBack}>
      <div className={`ww-reg-sheet__card ${styles.card}`} data-testid="registration-sheet">
        {title && (
          <div className={styles.head}>
            <span className={`ww-invite-modal-badge ${styles.badgeBrand}`}>
              <Icon name="wallet" size={32} color="#fff" />
            </span>
            <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">{title}</h2>
            <span className="ww-tag-pill">
              <strong>{fmt(copy.tag, { tag })}</strong>
              <span>{copy.domain}</span>
            </span>
            {reservedUntil !== undefined && (
              <span className={styles.reservedUntil}>
                {fmt(copy.reservedUntil, {
                  date: formatDateLabel(reservedUntil, now),
                  time: formatTimeLabel(reservedUntil),
                })}
              </span>
            )}
          </div>
        )}

        {note && <p className="ww-reg-sheet__note">{note}</p>}

        {settlement ? (
          <PaylinkSettlementBlock {...settlement} />
        ) : (
          payment && <RegistrationSheetPayment {...payment} />
        )}

        {notices}
        {actions}
      </div>
    </OnboardingCard>
  )
}

/** What the registration costs before the claim: the summary line, the amounts, and the network. */
function RegistrationSheetPayment({
  chainLabel,
  ...terms
}: NonNullable<RegistrationSheetProps["payment"]>) {
  const { total, sweepFee, tokenSymbol, tokenDecimals, kind, scheduleUnavailable } = terms
  const session = useSession()
  const fundingTokens = useDepositTokens(session, "registration")
  const free = kind === "earned_tag"
  const figure = (v: bigint) => formatDepositAmount(v, tokenDecimals)
  const due = (v: bigint) => formatDepositDue(v, tokenDecimals)
  const [aboutLimits, setAboutLimits] = useState<LimitsTopic>()

  // A swapped token's arrival sets the opening balance at the market rate.
  const swapped = fundingTokens?.options.find((t) => t.symbol === tokenSymbol)?.swapped

  return (
    <>
      <p className="ww-reg-sheet__summary" data-testid="registration-sheet-summary">
        <Icon name="coins" size={20} color="var(--ink)" />
        <span>
          {total === undefined ? (
            <>
              {free ? copy.summary.tagFree : ""}
              {copy.summary.confirming}
            </>
          ) : scheduleUnavailable ? (
            // No schedule, so no fee to name: the ask alone, and whether the tag is paid for.
            free ? (
              fmt(copy.summary.free, { amount: due(total) })
            ) : (
              fmt(copy.summary.claim, { amount: due(total) })
            )
          ) : free ? (
            sweepFee !== undefined && sweepFee > 0n ? (
              fmt(copy.summary.freeFunding, { amount: due(total), funding: figure(sweepFee) })
            ) : (
              fmt(copy.summary.free, { amount: due(total) })
            )
          ) : (
            fmt(copy.summary.claim, { amount: due(total) })
          )}
          {/* What and where, with logos, right under the ask: readers looked for it here. */}
          <span className={styles.fund} data-testid="registration-sheet-funding">
            <span className={styles.fundRow}>
              <span className={styles.fundLogos}>
                {fundingTokens?.offered.map((t) => (
                  <img
                    key={t.symbol}
                    src={depositTokenIcon(t.symbol)}
                    alt=""
                    width={20}
                    height={20}
                  />
                ))}
              </span>
              {fundingAssetsLabel(fundingTokens)}
            </span>
            <span className={styles.fundRow}>
              {fmtNodes(copy.network, {
                logo: <img src={ethIcon} alt="" width={20} height={20} />,
                chain: chainLabel,
              })}
            </span>
            <span className={styles.fundNote}>{copy.otherTokens}</span>
          </span>
        </span>
      </p>

      <div className={styles.details}>
        <div className={styles.amounts}>
          <DepositTermsRows
            {...terms}
            networkLabel={chainLabel}
            limitInfo={
              <InfoButton label={copy.aboutLimit} onClick={() => setAboutLimits("limit")} />
            }
          />
        </div>
        {swapped && (
          <p className={styles.warn} data-testid="registration-swap-warning">
            <Icon name="info-circle" size={16} color="var(--text-secondary)" />
            <span>{fmt(copy.openingBalance, { symbol: tokenSymbol })}</span>
          </p>
        )}
      </div>
      {aboutLimits && (
        <WalletAboutLimitsSheet
          topic={aboutLimits}
          // Before the claim: no account yet, and the address will come from the active deployment.
          capacity={{ kind: "active", token: fundingTokens?.settlement.address }}
          settlementSymbol={fundingTokens?.settlement.symbol}
          account={false}
          onClose={() => setAboutLimits(undefined)}
        />
      )}
    </>
  )
}

function PaylinkSettlementBlock({
  quote,
  tokenSymbol,
  tokenDecimals,
  speed,
}: NonNullable<RegistrationSheetProps["settlement"]>) {
  return (
    <>
      <p className="ww-reg-sheet__summary">
        <Icon name="coins" size={20} color="var(--ink)" />
        <span>{copy.paylink}</span>
      </p>
      <div className={styles.details}>
        <div className={styles.amounts}>
          <PaylinkSignupRows
            quote={quote}
            tokenSymbol={tokenSymbol}
            tokenDecimals={tokenDecimals}
            speed={speed}
          />
        </div>
      </div>
    </>
  )
}
