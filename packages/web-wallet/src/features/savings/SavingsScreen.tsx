import { useState } from "react"
import { Navigate, useNavigate } from "react-router-dom"
import { useSavings, type SavingsDirection } from "@obsidion/front-core"
import { Icon } from "@obsidion/web-ds"
import { usdAtomic } from "../../ui/format"
import { useHideBalances } from "../../ui/prefs"
import { BalanceSkeleton } from "../../ui/Skeletons"
import { usePhoneLayout } from "../../ui/usePhoneLayout"
import { HomeActions, type HomeAction } from "../../ui/screens/HomeActions"
import { HomeRail } from "../../ui/screens/HomeRail"
import { useActivityEntries } from "../../ui/screens/useActivityEntries"
import { ChooseEarnSheet, COMING_EARN_OPTIONS } from "./ChooseEarnSheet"
import { EarningsCalculator, EarningsCalculatorSheet, apyPercent } from "./EarningsCalculator"
import { MoveFundsSheet } from "./MoveFundsSheet"
import { SavingsDetailsSheet } from "./SavingsDetailsSheet"

type Sheet =
  | { kind: "move"; direction: SavingsDirection; amount?: string }
  | { kind: "details" }
  | { kind: "choose" }
  | { kind: "calculator" }

const HOW_IT_WORKS = [
  "Funds you move here are swapped to USDS and stay in your own private account.",
  "USDS earns the Sky Savings Rate. Rewards accrue every block and are credited daily.",
  "No lock-up. Move back to Main or withdraw at any time.",
]

/** The Savings page on Home's layout: the position card, what it earns on and the calculator beside the rail. */
export function SavingsScreen() {
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const { available, position, hydrated, moves } = useSavings()
  const [hideBal] = useHideBalances()
  const [sheet, setSheet] = useState<Sheet | null>(null)
  const { detailModals } = useActivityEntries()
  if (!available) return <Navigate to="/" replace />
  const apy = position?.apy
  const apyLabel = apy === undefined ? undefined : `${apyPercent(apy)} APY`
  const value = position ? usdAtomic(position.value) : "—"
  const shown = hideBal ? "$••••••" : value
  const openMove = (direction: SavingsDirection, amount?: string) =>
    setSheet({ kind: "move", direction, amount })
  const pending = moves.filter((move) => !move.deposit?.claimed).length
  const actions: HomeAction[] = [
    { title: "Add funds", icon: "receive", phoneIcon: "arrow-down", run: () => openMove("in") },
    { title: "Move to Main", icon: "payments-arrows", run: () => openMove("out") },
    { title: "Calculator", icon: "earn", run: () => setSheet({ kind: "calculator" }) },
  ]
  return (
    <div className="ww-home">
      <div className="ww-savings__main">
        <section className="ww-home__wallet">
          <div className="ww-home__balance">
            <div className="ww-home__balance-label">
              <span>Earn balance</span>
              <span className="ww-pill ww-pill--gold">USDS</span>
              {apyLabel && <span className="ww-pill ww-pill--green">{apyLabel}</span>}
            </div>
            {!hideBal && !hydrated ? (
              <BalanceSkeleton />
            ) : (
              <span className="ww-home__balance-value" data-testid="savings-balance">
                {shown}
              </span>
            )}
            <span className="ww-savings__stats">
              Rewards <b>paid daily</b>
              {pending > 0 && (
                <>
                  {" · "}
                  <button type="button" className="zkm-btn-reset" onClick={() => navigate("/")}>
                    {pending} {pending === 1 ? "move" : "moves"} pending
                  </button>
                </>
              )}
            </span>
          </div>
          <HomeActions actions={actions} phone={phone} />
        </section>
        <section className="ww-savings__card">
          <h3>You're earning on</h3>
          <div className="ww-savings__token">
            <span className="ww-savings__glyph" aria-hidden>
              $
            </span>
            <span>
              <b>USDS · Sky Savings Rate</b>
              <small>Dollar stablecoin issued by Sky</small>
            </span>
            <span className="ww-savings__token-rate">
              <b>{apyLabel ?? "Rate unavailable"}</b>
              <small>{shown} earning</small>
            </span>
          </div>
          <hr className="ww-divider" />
          <h4>How it works</h4>
          <ul className="ww-savings__points">
            {HOW_IT_WORKS.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
          <button
            type="button"
            className="zkm-btn-reset ww-savings__link"
            onClick={() => setSheet({ kind: "details" })}
          >
            Rate history, backing and risks <Icon name="chevron-right" size={10} />
          </button>
        </section>
        <section className="ww-savings__card">
          <h3>
            Earnings calculator
            <button
              type="button"
              className="zkm-btn-reset ww-savings__link"
              onClick={() => setSheet({ kind: "calculator" })}
            >
              Year by year <Icon name="chevron-right" size={10} />
            </button>
          </h3>
          <EarningsCalculator apy={apy} onMove={(amount) => openMove("in", String(amount))} />
        </section>
        <section className="ww-savings__card">
          <h3>
            Other ways to earn
            <button
              type="button"
              className="zkm-btn-reset ww-savings__link"
              onClick={() => setSheet({ kind: "choose" })}
            >
              Compare all <Icon name="chevron-right" size={10} />
            </button>
          </h3>
          {COMING_EARN_OPTIONS.map((option) => (
            <div className="ww-savings__other" key={option.id}>
              <span className="ww-savings__glyph ww-savings__glyph--small" aria-hidden>
                {option.glyph}
              </span>
              <b>{option.name}</b>
              <em>{option.rate}</em>
              <button
                type="button"
                className="zkm-btn-reset ww-pill ww-pill--muted"
                onClick={() => setSheet({ kind: "choose" })}
              >
                Soon · Notify me
              </button>
            </div>
          ))}
        </section>
      </div>
      {!phone && <HomeRail />}
      {sheet?.kind === "move" && (
        <MoveFundsSheet
          direction={sheet.direction}
          initialAmount={sheet.amount}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "details" && (
        <SavingsDetailsSheet
          apy={apy}
          onAddFunds={() => openMove("in")}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "choose" && (
        <ChooseEarnSheet apy={apy} earning={shown} onClose={() => setSheet(null)} />
      )}
      {sheet?.kind === "calculator" && (
        <EarningsCalculatorSheet
          apy={apy}
          onMove={(amount) => openMove("in", String(amount))}
          onClose={() => setSheet(null)}
        />
      )}
      {detailModals}
    </div>
  )
}
