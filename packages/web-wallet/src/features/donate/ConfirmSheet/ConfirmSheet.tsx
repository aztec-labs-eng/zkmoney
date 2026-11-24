/** An account's confirm sheet: who receives, the fee and total, who sees what, then the passkey. */
import type { ReactNode } from "react"
import type { DonationLink } from "@obsidion/sdk"
import { Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { fmt } from "../../../lib/fmt"
import { shortAddr, usdAtomic } from "../../../ui/format"
import { Modal } from "../../../ui/Modal"
import shared from "../donate.copy"
import common from "../donate.module.css"
import copy from "./ConfirmSheet.copy"
import styles from "./ConfirmSheet.module.css"

export function ConfirmSheet({
  link,
  amount,
  amountAtomic,
  decimals,
  feeAtomic,
  stage,
  onClose,
  onDonate,
}: {
  link: DonationLink
  /** The donation, as shown. */
  amount: string
  amountAtomic: bigint
  decimals: number
  feeAtomic: bigint | undefined
  stage: WithdrawStage | undefined
  onClose: () => void
  onDonate: () => void
}) {
  const { title } = link
  const rows: [string, ReactNode, string?][] = [
    [copy.to, title, shortAddr(link.recipient)],
    [copy.arrivesOn, copy.ethereum],
    [
      copy.fee,
      feeAtomic === undefined
        ? copy.feeLoading
        : feeAtomic === 0n
        ? copy.free
        : usdAtomic(feeAtomic, decimals),
    ],
    [
      copy.total,
      feeAtomic === undefined ? copy.feeLoading : usdAtomic(amountAtomic + feeAtomic, decimals),
    ],
    [fmt(copy.sees, { title }), copy.seesValue, copy.seesNot],
  ]
  return (
    <Modal
      variant="bare"
      label={fmt(copy.title, { amount, title })}
      onClose={stage ? undefined : onClose}
    >
      <div className={common.sheet} data-testid="donate-confirm">
        <div className={styles.sheetHead}>
          <span className={common.badgeSmall}>
            <Icon name="shield-check" size={26} />
          </span>
          <h2 className={common.sheetTitle}>{fmt(copy.title, { amount, title })}</h2>
        </div>
        <dl className={styles.rows}>
          {rows.map(([label, value, sub]) => (
            <div key={label} className={styles.row}>
              <dt>{label}</dt>
              <dd>
                <span>{value}</span>
                {sub && <small>{sub}</small>}
              </dd>
            </div>
          ))}
        </dl>
        <div className={common.pair}>
          <PrimaryGradientButton
            title={copy.cancel}
            buttonStyle="secondary"
            isDisabled={!!stage}
            onClick={onClose}
          />
          <PrimaryGradientButton
            title={copy.donate}
            isLoading={!!stage}
            isDisabled={feeAtomic === undefined || !!stage}
            onClick={onDonate}
          />
        </div>
        <p className={styles.passkey}>{copy.passkey}</p>
        {link.terms && (
          <a className={styles.terms} href={link.terms} target="_blank" rel="noopener noreferrer">
            {shared.terms}
          </a>
        )}
      </div>
    </Modal>
  )
}
