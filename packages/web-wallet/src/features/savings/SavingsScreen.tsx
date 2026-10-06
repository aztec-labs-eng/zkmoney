import { useState } from "react"
import { Navigate, useNavigate } from "react-router-dom"
import { useSavings, type SavingsDirection } from "@obsidion/front-core"
import { GradientText, HomeQuickActionsRow, Icon, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { usdAtomic } from "../../ui/format"
import { useHideBalances } from "../../ui/prefs"
import { BalanceSkeleton } from "../../ui/Skeletons"
import { useActivityEntries } from "../../ui/screens/useActivityEntries"
import { ChooseEarnSheet, COMING_EARN_OPTIONS } from "./ChooseEarnSheet"
import { EarningsCalculator, apyPercent } from "./EarningsCalculator"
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

/** The Savings page: the position and its actions, what it earns on, and the calculator. */
export function SavingsScreen() {
  const navigate = useNavigate()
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
  return (
    <div className="ww-savings">
      <section className="ww-home__wallet ww-savings__hero">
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
        <div className="ww-savings__actions">
          <HomeQuickActionsRow
            actions={[
              { title: "Add funds", icon: "receive", onClick: () => openMove("in") },
              { title: "Move to Main", icon: "payments-arrows", onClick: () => openMove("out") },
              { title: "Withdraw", icon: "tray-withdraw", onClick: () => {}, disabled: true },
            ]}
          />
          <small>Withdraw straight to Ethereum is coming soon.</small>
        </div>
      </section>
      <div className="ww-savings__columns">
        <div className="ww-savings__col">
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
        <section className="ww-savings__card ww-savings__col">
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
      </div>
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
        <CalculatorSheet
          apy={apy}
          onMove={(amount) => openMove("in", String(amount))}
          onClose={() => setSheet(null)}
        />
      )}
      {detailModals}
    </div>
  )
}

function CalculatorSheet({
  apy,
  onMove,
  onClose,
}: {
  apy: number | undefined
  onMove: (amount: number) => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      label="Earnings calculator"
      className="ww-deposit-warning ww-sheet--detail ww-savings-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <GradientText size={24} weight={700}>
        Earnings calculator
      </GradientText>
      <EarningsCalculator apy={apy} detailed onMove={onMove} />
    </Modal>
  )
}
