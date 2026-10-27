import { useNavigate } from "react-router-dom"
import { tokenAmountFigure, usdAtomicFloor } from "../../ui/format"
import { useGold, type GoldView } from "./useGold"
import "./gold.css"

/** The balance in troy ounces, e.g. `1.25 oz`. */
export function ounces(gold: Pick<GoldView, "token">, atomic: bigint): string {
  return tokenAmountFigure(atomic, gold.token!.decimals, "oz")
}

/** Home's Gold row: the balance in ounces and its USD value, opening the Gold screen. Hidden without Gold. */
export function GoldRow() {
  const gold = useGold()
  const navigate = useNavigate()
  if (!gold.available || !gold.token) return null
  return (
    <button
      type="button"
      className="zkm-btn-reset ww-gold-row"
      onClick={() => navigate("/gold")}
      data-testid="home-gold-row"
    >
      <span>Gold</span>
      <span className="ww-gold-row__figures">
        <b>{gold.balance !== undefined ? ounces(gold, gold.balance) : "…"}</b>
        <span className="ww-gold-row__usd">
          {gold.value !== undefined ? usdAtomicFloor(gold.value) : ""}
        </span>
      </span>
    </button>
  )
}
