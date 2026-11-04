import type { ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../lib/fmt"
import { ChainIcon } from "../ChainIcon"
import copy from "./flow.copy"
import styles from "./flow.module.css"

/**
 * The picked network and coin over a step. Unlocked it opens the picker; locked it only names them.
 */
export function Crumb({
  network,
  coin,
  coinIcon,
  locked,
  onOpen,
  testId = "deposit-crumb",
}: {
  network: { chainId: number; name: string }
  coin: string
  coinIcon: ReactNode
  locked: boolean
  onOpen: () => void
  testId?: string
}) {
  if (locked)
    return (
      <div className={styles.crumbBar}>
        <p className={styles.crumbLocked}>
          {fmt(copy.crumb.locked, { network: network.name, coin })}
        </p>
      </div>
    )
  return (
    <div className={styles.crumbBar}>
      <button
        type="button"
        className={`zkm-btn-reset ${styles.crumb}`}
        data-testid={testId}
        aria-haspopup="dialog"
        aria-label={copy.crumb.change}
        onClick={onOpen}
      >
        <span className={styles.crumbCoin}>
          {coinIcon}
          <span className={styles.crumbChain}>
            <ChainIcon chainId={network.chainId} name={network.name} size={10} />
          </span>
        </span>
        <span className={styles.crumbText}>
          {fmt(copy.crumb.label, { coin, network: network.name })}
        </span>
        <Icon name="chevron-down" size={12} color="var(--text-secondary)" />
      </button>
    </div>
  )
}
