/** The page both donors share: the hero, the amounts and their cost, the terms, the action and who sees what. */
import type { ReactNode } from "react"
import type { DonationLink } from "@obsidion/sdk"
import { Icon } from "@obsidion/web-ds"
import type { DonateState } from "@obsidion/wallet-features/flows/donate/donateTransition"
import { fmt } from "../../../lib/fmt"
import { BrandLockup } from "../../../ui/BrandLockup"
import { DonateAmounts } from "../DonateAmounts/DonateAmounts"
import { DonateHero } from "../DonateHero/DonateHero"
import { DonationCost } from "../DonationCost/DonationCost"
import { TermsAccept } from "../TermsAccept/TermsAccept"
import shared from "../donate.copy"
import common from "../donate.module.css"
import styles from "./DonatePage.module.css"

export function DonatePage({
  link,
  decimals,
  header,
  state,
  maxAtomic,
  feeAtomic,
  over,
  onPreset,
  onOther,
  onAccept,
  footer,
  action,
  children,
}: {
  link: DonationLink
  decimals: number
  /** The account's balance, top right. */
  header?: string
  state: DonateState
  maxAtomic: bigint | undefined
  /** The network fee a donation pays on top; undefined until priced. */
  feeAtomic: bigint | undefined
  over: boolean
  onPreset: (atomic: bigint) => void
  onOther: (typed: string) => void
  onAccept: (accepted: boolean) => void
  footer?: ReactNode
  action: ReactNode
  children?: ReactNode
}) {
  return (
    <div className={common.page}>
      <div className={common.column} data-testid="donate-page">
        <header className={common.top}>
          <BrandLockup />
          {header && <span className={styles.balance}>{header}</span>}
        </header>
        <DonateHero link={link} decimals={decimals} />
        <DonateAmounts
          choice={state.choice}
          decimals={decimals}
          maxAtomic={maxAtomic}
          over={over}
          onPreset={onPreset}
          onOther={onOther}
        />
        <DonationCost
          amountAtomic={state.choice.atomic}
          feeAtomic={feeAtomic}
          decimals={decimals}
        />
        {footer}
        <TermsAccept link={link} accepted={state.accepted} onChange={onAccept} />
        {action}
        <p className={styles.sees}>
          <Icon name="lock" size={12} />
          {fmt(shared.sees, { title: link.title })}
        </p>
      </div>
      {children}
    </div>
  )
}
