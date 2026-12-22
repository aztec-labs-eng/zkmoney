import { useRef, type ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { PickerMenu, type PickerChoices } from "../PickerMenu/PickerMenu"
import copy from "./TransferWidget.copy"
import styles from "./TransferWidget.module.css"

export interface TransferAsset {
  icon: ReactNode
  symbol: string
  detail: string
  onPick?: () => void
  menu?: PickerChoices
  onDismiss?: () => void
  testId?: string
}

export interface TransferSide {
  label: string
  who: string
  action?: ReactNode
  onPickWho?: () => void
  whoTestId?: string
  amount: ReactNode
  approx?: boolean
  note?: ReactNode
  asset: TransferAsset
  testId?: string
}

function AssetChip({ asset }: { asset: TransferAsset }) {
  const slot = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const open = asset.menu != null
  const body = (
    <>
      {asset.icon}
      <span className={styles.chipText}>
        <b>{asset.symbol}</b>
        <small>{asset.detail}</small>
      </span>
    </>
  )
  return (
    <div className={styles.slot} ref={slot}>
      {asset.onPick ? (
        <button
          ref={trigger}
          type="button"
          className={`zkm-btn-reset zkm-pressable ${styles.chip}`}
          data-testid={asset.testId ?? "transfer-asset"}
          aria-haspopup={asset.onDismiss ? "listbox" : undefined}
          aria-expanded={asset.onDismiss ? open : undefined}
          onClick={asset.onPick}
        >
          {body}
          <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
        </button>
      ) : (
        <span className={styles.chip} data-testid={asset.testId ?? "transfer-asset"}>
          {body}
        </span>
      )}
      {asset.menu && (
        <PickerMenu anchor={slot} trigger={trigger} onDismiss={asset.onDismiss} {...asset.menu} />
      )}
    </div>
  )
}

export function TransferWidget({ from, to }: { from: TransferSide; to: TransferSide }) {
  return (
    <div className={styles.transfer}>
      {[from, to].map((side) => (
        <div
          key={side.label}
          className={side.asset.menu != null ? `${styles.side} ${styles.open}` : styles.side}
          data-testid={side.testId}
        >
          {side === to && (
            <span className={styles.arrow} aria-hidden>
              <Icon name="arrow-down" size={16} />
            </span>
          )}
          <span className={styles.who}>
            <b>{side.label}</b>
            {side.onPickWho ? (
              <button
                type="button"
                className={`zkm-btn-reset zkm-pressable ${styles.whoBtn}`}
                data-testid={side.whoTestId}
                onClick={side.onPickWho}
              >
                {side.who}
                <Icon name="chevron-down" size={12} color="var(--text-secondary)" />
              </button>
            ) : (
              <>
                {side.who}
                {side.action}
              </>
            )}
          </span>
          <div className={styles.row}>
            <span className={styles.amount}>
              <span className={side.approx ? styles.approx : styles.exact}>
                {side.approx && <span aria-hidden>{copy.approx}</span>}
                {side.amount}
              </span>
              <small>{side.note || "\u00a0"}</small>
            </span>
            <AssetChip asset={side.asset} />
          </div>
        </div>
      ))}
    </div>
  )
}
