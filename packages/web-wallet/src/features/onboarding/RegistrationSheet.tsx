import type { ReactNode } from "react"
import type { Address } from "viem"
import { Icon } from "@obsidion/web-ds"
import { formatDateLabel, formatTimeLabel } from "@obsidion/front-core"
import { OnboardingCard } from "./OnboardingCard"
import { DepositAddressRow, DepositPayBlock } from "./steps/DepositAddress"
import {
  DepositTermsRows,
  depositTotal,
  formatDepositAmount,
  formatDepositDue,
  formatDepositSeen,
} from "./steps/DepositTermsRows"

export interface RegistrationSheetProps {
  /** Bare tag, rendered as the @tag pill. */
  tag: string
  /** Sheet heading. "Activate account" wherever a reservation is waiting on its deposit. */
  title: string
  /** NameClaim deadline, unix seconds. */
  deadline?: number
  /** State prose the design has no slot for: expired, wrong chain, queued. */
  note?: ReactNode
  /** What to send. The address half is absent until the claim returns one. */
  payment?: {
    chainLabel: string
    minimum: bigint
    fpcCut?: bigint
    fee: bigint
    free: boolean
    tokenSymbol: string
    /** What the user may send: the settlement token and anything the pool swaps into it. */
    fundingAssets: string
    tokenDecimals: number
    /** The reserved address, once the claim has published one. */
    address?: Address
    token?: Address
    chainId?: number
    /** Already at the address, in base units; drives the shortfall line. */
    received?: bigint
    /** The machine has the deposit: report rather than ask. */
    funded?: boolean
    /** "Checked just now · Check again · Retry", under the address. */
    checkNote?: ReactNode
  }
  /** Inline feedback under the payment block. */
  notices?: ReactNode
  /** Caller CTAs — deposit, enter-now, log out. */
  actions?: ReactNode
  /** Withheld while the gate is not dismissible: a queued user has nothing to close back to. */
  onClose?: () => void
  /** The onboarding card's wide frame, or the wallet's standard sheet sizing. */
  variant?: "onboarding" | "wallet"
}

/**
 * The one registration sheet (Figma 10788:26927 / 10788:27111). Every surface that shows a
 * reservation opens this: the terms step before the address exists, the pending step after it
 * does, and the Home hero. A fixed sheet whose card scrolls, so the close button always sits in
 * the same corner.
 */
export function RegistrationSheet({
  tag,
  title,
  deadline,
  note,
  payment,
  notices,
  actions,
  onClose,
  variant = "onboarding",
}: RegistrationSheetProps) {
  return (
    <OnboardingCard
      className={
        variant === "wallet" ? "ww-reg-sheet ww-reg-sheet--wallet" : "ww-modal--create ww-reg-sheet"
      }
      onClose={onClose}
    >
      <div className="ww-reg-sheet__card">
        <div className="ww-reg-sheet__head">
          <span className="ww-invite-modal-badge ww-invite-modal-badge--brand">
            <Icon name="wallet" size={32} color="#fff" />
          </span>
          <h2 className="ww-invite-modal-title ww-invite-modal-title--lg">{title}</h2>
          <span className="ww-tag-pill">
            <strong>@{tag}</strong>
            <span>.zk.money</span>
          </span>
          {deadline !== undefined && deadline > 0 && (
            <span className="ww-reserved-until">
              Reserved until {formatDateLabel(deadline * 1000)}, {formatTimeLabel(deadline * 1000)}
            </span>
          )}
        </div>

        {note && <p className="ww-reg-sheet__note">{note}</p>}

        {payment && <RegistrationSheetPayment {...payment} />}

        {notices}
        {actions}
      </div>
    </OnboardingCard>
  )
}

/** What to send and where: the summary line, the address, the amounts, and the network warning. */
function RegistrationSheetPayment({
  address,
  token,
  chainId,
  chainLabel,
  fundingAssets,
  received,
  funded,
  checkNote,
  ...terms
}: NonNullable<RegistrationSheetProps["payment"]>) {
  const { tokenDecimals } = terms
  const fmt = (v: bigint) => formatDepositAmount(v, tokenDecimals)
  const due = (v: bigint) => formatDepositDue(v, tokenDecimals)
  const got = (v: bigint) => formatDepositSeen(v, tokenDecimals)
  const total = depositTotal(terms)
  const seen = received !== undefined && received > 0n ? received : undefined
  const remaining = seen !== undefined && total > seen ? total - seen : undefined

  // Covered: the machine has what it needs, so the sheet stops asking and reports.
  if (funded || (seen !== undefined && seen >= total)) {
    return (
      <div className="ww-deposit-panel ww-deposit-panel--funded">
        <Icon name="check-circle" size={20} color="var(--accent-green)" />
        <span>Deposit received{seen ? `: ${got(seen)}` : ""}. Confirming your name.</span>
      </div>
    )
  }

  const warning = (
    <p className="ww-reg-sheet__warn">
      <Icon name="info-circle" size={16} color="var(--text-secondary)" />
      <span>
        Fund with {fundingAssets} on {chainLabel}. Other tokens or networks can&apos;t be recovered.
      </span>
    </p>
  )

  return (
    <>
      <p className="ww-reg-sheet__summary">
        <Icon name="coins" size={20} color="#fff" />
        <span>
          {remaining ? (
            <>
              {got(seen!)} of {due(total)} received. Send at least <strong>{due(remaining)}</strong>{" "}
              more to the address below.
            </>
          ) : terms.free ? (
            <>
              The tag is free.{" "}
              {terms.fee > 0n
                ? `Send ${due(total)} or more: ${fmt(
                    terms.fee,
                  )} covers the registration relay. Network funding is deducted separately as shown below.`
                : `${
                    total > 0n ? `Send ${due(total)} or more` : "Send any amount"
                  }. Network deductions are shown below.`}
            </>
          ) : total > 0n ? (
            <>Send {due(total)} or more. Your opening balance after deductions is shown below.</>
          ) : (
            <>Send any amount. Network deductions are shown below.</>
          )}
        </span>
      </p>

      <div className="ww-reg-sheet__details">
        {address && <DepositAddressRow address={address} note={checkNote} />}
        <div className="ww-reg-sheet__amounts">
          <DepositTermsRows {...terms} networkLabel={chainLabel} />
        </div>
        {address && token && chainId !== undefined ? (
          <DepositPayBlock
            address={address}
            token={token}
            chainId={chainId}
            total={remaining ?? total}
            note={warning}
          />
        ) : (
          warning
        )}
      </div>
    </>
  )
}
