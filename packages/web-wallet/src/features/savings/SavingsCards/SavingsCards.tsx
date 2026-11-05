import type { PositionHolding } from "@obsidion/front-core/positions"
import { Icon } from "@obsidion/web-ds"
import { fmt } from "../../../lib/fmt"
import copy from "./SavingsCards.copy"
import styles from "./SavingsCards.module.css"

/**
 * Under Home's card on the Savings account: the calculator, then what it earns on. Given `vaults`,
 * the vault positions; else Sky's. The rate lives in the APY pill above.
 */
export function SavingsCards({
  onCalculator,
  vaults,
}: {
  onCalculator: () => void
  vaults?: readonly PositionHolding[]
}) {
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
            <small>{copy.calculatorBody}</small>
          </span>
          <Icon name="chevron-right" size={16} />
        </div>
      </button>
      <section className={styles.card}>
        <h3>{copy.earningOn}</h3>
        {vaults ? (
          vaults.map((vault) => (
            <div key={vault.featureId} className={styles.token}>
              <span className={styles.glyph} aria-hidden>
                $
              </span>
              <span>
                <b>
                  {vault.figure
                    ? fmt(copy.vault, { asset: vault.figure.asset.symbol, name: vault.name ?? "" })
                    : vault.name}
                </b>
              </span>
            </div>
          ))
        ) : (
          <div className={styles.token}>
            <span className={styles.glyph} aria-hidden>
              $
            </span>
            <span>
              <b>{copy.sky}</b>
              <small>{copy.skyBody}</small>
            </span>
          </div>
        )}
      </section>
    </>
  )
}
