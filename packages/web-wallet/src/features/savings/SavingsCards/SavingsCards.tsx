import { Icon } from "@obsidion/web-ds"
import copy from "./SavingsCards.copy"
import styles from "./SavingsCards.module.css"

/** Under Home's card on the Savings account: the calculator, then what it earns on. The rate lives in the APY pill above. */
export function SavingsCards({ onCalculator }: { onCalculator: () => void }) {
  return (
    <>
      <button
        type="button"
        className={`zkm-btn-reset zkm-pressable ${styles.card} ${styles.calc}`}
        onClick={onCalculator}
      >
        <div className={styles.token}>
          <span className={`${styles.glyph} ${styles.glyphCalc}`} aria-hidden>
            <Icon name="calculator" size={18} />
          </span>
          <span>
            <b>{copy.calculator}</b>
            <small>{copy.calculatorNote}</small>
          </span>
          <Icon name="chevron-right" size={16} />
        </div>
      </button>
      <section className={styles.card}>
        <h3>{copy.earningOn}</h3>
        <div className={styles.token}>
          <span className={styles.glyph} aria-hidden>
            {copy.glyph}
          </span>
          <span>
            <b>{copy.asset}</b>
            <small>{copy.assetNote}</small>
          </span>
        </div>
      </section>
    </>
  )
}
