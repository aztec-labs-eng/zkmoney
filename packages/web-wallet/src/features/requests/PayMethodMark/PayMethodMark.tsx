import type { AppKind } from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import styles from "./PayMethodMark.module.css"

const BRAND_LETTERS = { revolut: "R", venmo: "V", paypal: "P" } as const

/** The tile that leads a way to get paid: the app's own brand tile, else the way's icon. */
export function PayMethodMark({ brand, icon }: { brand?: AppKind; icon: string }) {
  return brand ? (
    <span className={`${styles.tile} ${styles[brand]}`} aria-hidden>
      {BRAND_LETTERS[brand]}
    </span>
  ) : (
    <span className={styles.tile} aria-hidden>
      <Icon name={icon} size={18} />
    </span>
  )
}
