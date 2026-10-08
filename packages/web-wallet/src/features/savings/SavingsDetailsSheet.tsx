import { GradientText, PrimaryGradientButton, TopNavIconButton } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import { DepositFact } from "../../ui/screens/DepositFact"
import { apyPercent } from "./EarningsCalculator"

/** Sky's published yearly rates, as the frames show them; the current year reads the live rate. */
const RATE_HISTORY: [string, number][] = [
  ["2023", 0.05],
  ["2024", 0.08],
  ["2025", 0.065],
]

/** Where Sky's 2025 protocol income came from. */
const YIELD_SOURCES: [string, number][] = [
  ["Lending", 41],
  ["Market making", 41],
  ["US treasuries", 18],
]

const QUESTIONS: [string, string][] = [
  [
    "Can I lose my principal?",
    "USDS aims to hold $1. A smart contract fault or a loss of the peg could reduce what your shares redeem for.",
  ],
  [
    "Why is this rate higher than a bank's?",
    "Sky passes on its protocol income: overcollateralized lending, treasury holdings and market making.",
  ],
  [
    "What happens when Sky changes the rate?",
    "Your balance earns at the new rate from that moment. Nothing is locked.",
  ],
  [
    "Where does my USDS actually sit?",
    "In your own private account on zk.money, as shares of Sky's savings vault.",
  ],
]

/** The key facts rows; Home's card inlines them under "How it works" too. */
export function KeyFacts() {
  return (
    <>
      <DepositFact label="Token">
        <b>USDS (1 USDS ≈ $1)</b>
      </DepositFact>
      <DepositFact label="Yield source">
        <b>Sky Savings Rate</b>
      </DepositFact>
      <DepositFact label="Rate">
        <b>Variable, set by Sky governance</b>
      </DepositFact>
      <DepositFact label="Rewards">
        <b>Accrue every block</b>
      </DepositFact>
      <DepositFact label="Liquidity">
        <b>Move back or withdraw any time, no lock-up</b>
      </DepositFact>
      <DepositFact label="Privacy">
        <b>Held in your private zk.money account</b>
      </DepositFact>
      <DepositFact label="Risks">
        <b>Smart contract, USDS peg, rate changes</b>
      </DepositFact>
    </>
  )
}

/** Yearly rate bars, the live rate last. */
export function RateHistory({ apy }: { apy: number | undefined }) {
  const history: [string, number | undefined][] = [...RATE_HISTORY, ["2026 so far", apy]]
  const peak = Math.max(...history.map(([, rate]) => rate ?? 0), 0.01)
  return (
    <div className="ww-savings-sheet__history" role="img" aria-label="Yearly savings rate">
      {history.map(([year, rate], i) => (
        <div key={year} data-current={i === history.length - 1 || undefined}>
          <span>{rate === undefined ? "—" : apyPercent(rate)}</span>
          <i style={{ height: `${(100 * (rate ?? 0)) / peak}%` }} />
          <small>{year}</small>
        </div>
      ))}
    </div>
  )
}

/** Sky's income split as a bar plus legend. */
export function YieldSources() {
  return (
    <>
      <div className="ww-savings-sheet__sources" aria-hidden>
        {YIELD_SOURCES.map(([name, share]) => (
          <i key={name} style={{ flexGrow: share }} />
        ))}
      </div>
      <ul className="ww-savings-sheet__legend">
        {YIELD_SOURCES.map(([name, share]) => (
          <li key={name}>
            {name} {share}%
          </li>
        ))}
      </ul>
    </>
  )
}

/** What Savings runs on: the token, the rate's history and backing, the risks. */
export function SavingsDetailsSheet({
  apy,
  onAddFunds,
  onClose,
}: {
  apy: number | undefined
  onAddFunds: () => void
  onClose: () => void
}) {
  return (
    <Modal
      variant="bare"
      label="USDS Savings Rate"
      className="ww-deposit-warning ww-sheet--detail ww-savings-sheet"
      onClose={onClose}
    >
      <div className="ww-deposit-warning__close">
        <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
      </div>
      <div className="ww-savings-sheet__head">
        <span className="ww-savings__glyph" aria-hidden>
          $
        </span>
        <span>
          <GradientText size={24} weight={700}>
            USDS Savings Rate
          </GradientText>
          <small>Token: USDS · Issuer: Sky · Source: Sky protocol income</small>
        </span>
      </div>
      <p className="ww-savings-sheet__rate">
        <b>{apy === undefined ? "—" : apyPercent(apy)}</b> per year · variable · accrues every block
      </p>
      <p className="ww-sheet__note">
        Funds you move to Savings are swapped to USDS, a dollar stablecoin issued by Sky, and placed
        in the Sky Savings Rate. The yield comes from Sky's protocol income: overcollateralized
        lending, US treasury holdings and market making. USDS stays in your own private account on
        zk.money. Nobody can see your balance, and you can move it back to Main Account at any time.
      </p>
      <section className="ww-savings-sheet__section">
        <h4>Key facts</h4>
        <KeyFacts />
      </section>
      <section className="ww-savings-sheet__section">
        <h4>Rate history</h4>
        <RateHistory apy={apy} />
      </section>
      <section className="ww-savings-sheet__section">
        <h4>Where the yield comes from (Sky, 2025)</h4>
        <YieldSources />
      </section>
      <section className="ww-savings-sheet__section">
        <h4>Questions</h4>
        {QUESTIONS.map(([question, answer]) => (
          <details key={question} className="ww-savings-sheet__question">
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </section>
      <PrimaryGradientButton
        title="Add to Savings"
        onClick={onAddFunds}
        style={{ width: "100%" }}
      />
    </Modal>
  )
}
