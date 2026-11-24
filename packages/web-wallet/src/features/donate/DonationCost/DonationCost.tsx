/** What a chosen donation costs before Donate: the network fee on top, and the total that leaves the balance. */
import { usdAtomic } from "../../../ui/format"
import copy from "./DonationCost.copy"
import styles from "./DonationCost.module.css"

export function DonationCost({
  amountAtomic,
  feeAtomic,
  decimals,
}: {
  /** The donation; nothing shows until one is chosen. */
  amountAtomic: bigint | undefined
  /** The network fee; undefined until priced. */
  feeAtomic: bigint | undefined
  decimals: number
}) {
  if (amountAtomic === undefined) return null
  const fee =
    feeAtomic === undefined
      ? copy.checking
      : feeAtomic === 0n
      ? copy.free
      : usdAtomic(feeAtomic, decimals)
  const total =
    feeAtomic === undefined ? copy.checking : usdAtomic(amountAtomic + feeAtomic, decimals)
  return (
    <dl className={styles.cost} data-testid="donate-cost">
      <div className={styles.row}>
        <dt>{copy.fee}</dt>
        <dd>{fee}</dd>
      </div>
      <div className={styles.row}>
        <dt>{copy.total}</dt>
        <dd className={styles.total}>{total}</dd>
      </div>
    </dl>
  )
}
