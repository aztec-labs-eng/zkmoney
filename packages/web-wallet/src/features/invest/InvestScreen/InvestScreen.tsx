import { useState } from "react"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core"
import type { SavingsDirection } from "@obsidion/front-core"
import type { PositionHolding } from "@obsidion/front-core/positions"
import { useSession } from "../../../session/session"
import { useActionGuard } from "../../actionGate"
import { MoveFundsSheet } from "../../savings/MoveFundsSheet/MoveFundsSheet"
import { tokenAtomic, usdAtomicFloor } from "../../../ui/format"
import { investHoldings } from "../investView"
import copy from "./InvestScreen.copy"
import styles from "./InvestScreen.module.css"

const held = (p: PositionHolding) => (p.shares ?? 0n) > 0n

/** The token positions, each in its presented unit and its dollar value at its feed. */
export function InvestScreen() {
  const positions = useStore(useSession().positionHoldings, investHoldings)
  const [sheet, setSheet] = useState<SavingsDirection | null>(null)
  const guard = useActionGuard()
  const open = (direction: SavingsDirection) => guard("savings", () => setSheet(direction))
  return (
    <div className="ww-panel">
      <div className="ww-panel__head">
        <GradientText size={24} weight={700}>
          {copy.title}
        </GradientText>
      </div>
      <div className="ww-panel__scroll">
        {positions.length === 0 ? (
          <p className="ww-sheet__note">{copy.empty}</p>
        ) : (
          <ul className={styles.rows} aria-label={copy.label} data-testid="invest-positions">
            {positions.map((p) => (
              <li key={p.featureId} data-testid={`invest-${p.featureId}`}>
                <span>{p.name ?? copy.other}</span>
                <b data-testid="invest-amount">
                  {p.shares !== undefined && p.figure && p.symbol
                    ? tokenAtomic(p.shares, p.figure.shareDecimals, p.symbol)
                    : copy.unread}
                </b>
                <small>{p.usd === undefined ? copy.unread : usdAtomicFloor(p.usd)}</small>
              </li>
            ))}
          </ul>
        )}
        <div className={styles.actions}>
          <PrimaryGradientButton
            title={copy.add}
            isDisabled={positions.length === 0}
            onClick={() => open("in")}
          />
          <PrimaryGradientButton
            title={copy.withdraw}
            isDisabled={!positions.some(held)}
            onClick={() => open("out")}
          />
        </div>
      </div>
      {sheet && <MoveFundsSheet kind="token" direction={sheet} onClose={() => setSheet(null)} />}
    </div>
  )
}
