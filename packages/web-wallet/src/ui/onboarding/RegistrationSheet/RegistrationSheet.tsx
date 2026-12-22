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
  tag: string
  title?: string
  reservedUntil?: number
  now: number
  note?: ReactNode
  payment?: {
    chainLabel: string
    total?: bigint
    fee?: bigint
    sweepFee?: bigint
    scheduleUnavailable?: boolean
    kind: RegistrationKind
    tokenSymbol: string
    swapAssets?: string
    tokenDecimals: number
  }
  settlement?: {
    quote?: PaylinkSignupQuote
    tokenSymbol: string
    tokenDecimals: number
    speed?: ReactNode
  }
  notices?: ReactNode
  actions?: ReactNode
  onClose?: () => void
  onBack?: () => void
}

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
