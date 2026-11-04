import { useEffect, useRef, useState } from "react"
import { ContactRow, Icon, RowChevron, Spinner } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import { shortL1Addr } from "../../../ui/format"
import type { SavedL1Wallet } from "../../withdraw/savedL1Wallets"
import type { useL1Wallet } from "../../../session/l1Wallet"
import copy from "./ChangeWalletPicker.copy"
import styles from "../../../ui/flow/flow.module.css"

type L1Wallet = ReturnType<typeof useL1Wallet>

type Saved =
  | { saved: readonly SavedL1Wallet[]; onSaved: (wallet: SavedL1Wallet) => void }
  | { saved?: undefined; onSaved?: undefined }

/**
 * The deposit flow's wallet picker: another account in the same wallet, another wallet, or a saved
 * wallet. The sheet under it follows the account the wallet then sends from.
 */
export function ChangeWalletPicker({
  l1,
  saved = [],
  onSaved,
  onPicked,
}: {
  l1: Pick<L1Wallet, "account" | "walletName" | "switchAccount" | "connectAnother">
  onPicked: () => void
} & Saved) {
  const wallet = l1.walletName ?? copy.walletFallback
  // Open while the wallet's account dialog is up; a refusal stays here.
  const [waiting, setWaiting] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const switchAccount = async () => {
    setWaiting(true)
    const switched = await l1.switchAccount()
    if (!mounted.current) return
    setWaiting(false)
    if (switched !== false) onPicked()
  }
  const action = (
    testId: string,
    icon: string,
    title: string,
    detail: string,
    onClick: () => void,
    busy = false,
  ) => (
    <button
      type="button"
      className={`zkm-btn-reset zkm-pressable ww-move-landing__new ${styles.row}`}
      data-testid={testId}
      disabled={waiting}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      <span className="ww-move-landing__plus">
        {busy ? <Spinner size={22} /> : <Icon name={icon} size={22} color="#fff" />}
      </span>
      <span>
        <b>{title}</b>
        <small>{detail}</small>
      </span>
      {!waiting && <RowChevron />}
    </button>
  )
  const isConnected = (address: string) => address.toLowerCase() === l1.account?.toLowerCase()
  return (
    <div className="ww-picker-list">
      <div className={styles.rows}>
        {action(
          "change-wallet-switch",
          "refresh",
          copy.switchAccount,
          fmt(waiting ? copy.waiting : copy.switchAccountDetail, { wallet }),
          () => void switchAccount(),
          waiting,
        )}
        {action("change-wallet-another", "wallet", copy.another, copy.anotherDetail, () => {
          l1.connectAnother()
          onPicked()
        })}
      </div>
      {saved.length > 0 && (
        <div className="ww-picker-list__rows" inert={waiting}>
          <span className="ww-picker-list__section">{copy.saved}</span>
          <div className="ww-move-landing__list">
            {saved.map((row) => (
              <ContactRow
                key={row.address}
                name={row.name}
                tag={shortL1Addr(row.address)}
                isL1
                trailing={
                  isConnected(row.address) ? (
                    <span className="ww-picker-list__check" role="img" aria-label={copy.connected}>
                      <Icon name="check" size={12} color="#212121" />
                    </span>
                  ) : undefined
                }
                onClick={() => (isConnected(row.address) ? onPicked() : onSaved?.(row))}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
